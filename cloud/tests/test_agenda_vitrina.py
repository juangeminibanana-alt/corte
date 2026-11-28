"""Planeación de grabaciones sobre una vitrina de ensayo y el esquema SQLite de CUTGC."""
from __future__ import annotations

import json
import sqlite3
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'hub'))
from creatorhub.api.rutas import DespachadorHub
from creatorhub.interfaces import CTX_UI
from creatorhub.local import agenda_vitrina
from creatorhub.sincronizador import _Sincronizador
from creatorhub.tiktok.showcase import ShowcaseCreator

AHORA = int(datetime(2026, 11, 27, 16, tzinfo=timezone.utc).timestamp())  # viernes en México


class AgendaVitrinaTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript((ROOT / 'hub/creatorhub/almacen/schema.sql').read_text(encoding='utf-8'))
        self.db.execute("INSERT INTO meta(clave, valor) VALUES('local_rev','0')")
        self.db.execute('INSERT INTO preferencias_sinc(id,valor_json,actualizado_at) VALUES(1,?,0)',
                        (json.dumps({'capacidad_videos_dia': 1, 'dias_videos': [0, 4]}),))
        self.db.commit()
        self.grant = {'open_id': 'cuenta-ensayo', 'user_type': 1, 'granted_scopes': ['creator.showcase.read']}
        self.almacen = Mock()
        self.almacen.epoca.return_value = 1
        self.almacen.lector.return_value = self.almacen.escritor.return_value = self.db
        self.api_shop = Mock()
        self.vitrina = ShowcaseCreator(self.api_shop, SimpleNamespace(leer=lambda: dict(self.grant)),
                                       lambda: {'estado': 'conectada'}, self.almacen, lambda: AHORA)
        self.bus = Mock()
        self.api = DespachadorHub(SimpleNamespace(showcase=self.vitrina, bus=self.bus, almacen=self.almacen))

    def pedir(self, metodo, body=b'{}'):
        r = self.api.despachar(metodo, '/api/plan/vitrina', '', {}, body, CTX_UI)
        return r.status, json.loads(r.cuerpo)

    def pagina(self, *ids):
        return {'products': [{'id': pid, 'title': 'Artículo ' + pid} for pid in ids], 'total_count': len(ids)}

    def insertar_plan(self, pid, estado, fecha, nota=''):
        self.db.execute('''INSERT INTO plan_videos(id,product_id,titulo,estado,fecha_plan,notas,creado_at,actualizado_at)
                    VALUES(?,?,?,?,?,?,0,0)''', ('plan-' + pid, pid, 'Título manual', estado, fecha, nota))

    def muestra(self, pid):
        self.db.execute('''INSERT INTO muestras(application_id, product_id,estado_api,clase,subestado,
            clase_desde_at, primera_vez_at, huella, actualizado_at,en_cohorte_desde_at)
            VALUES(?,?,'SHIPPED','debe_video','por_grabar',1,1,'x',1,1)''', ('m-' + pid, pid))

    def test_une_planes_respeta_cupo_dias_y_avance_y_conserva_la_muestra_real(self):
        self.assertEqual(self.pedir('GET'), (200, {'activa': False}))
        self.insertar_plan('10', 'planeada', '2026-11-27', 'No mover')
        self.insertar_plan('12', 'por_planear', None, 'Conservar mi nota')
        self.insertar_plan('13', 'publicada', None)
        self.muestra('11')
        self.api_shop.llamar.return_value = self.pagina('12', '13', '14', '11', '10')
        status, dato = self.pedir('POST')
        self.assertEqual(status, 200)
        self.assertEqual((dato['total'], dato['creados'], dato['agendados'], dato['conservados']), (5,2,1,2))
        planes = {p['product_id']: p for p in self.db.execute('SELECT * FROM plan_videos')}
        self.assertEqual((planes['10']['notas'], planes['10']['rev'], planes['10']['fecha_plan']), ('No mover',1,'2026-11-27'))
        self.assertEqual((planes['11']['application_id'], planes['11']['fecha_plan']), ('m-11','2026-11-30'))
        self.assertEqual((planes['12']['notas'], planes['12']['rev'], planes['12']['fecha_plan']), ('Conservar mi nota',2,'2026-12-04'))
        self.assertEqual((planes['14']['application_id'], planes['14']['fecha_plan']), (None,'2026-12-07'))
        self.assertEqual(planes['13']['estado'], 'publicada')
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM muestras').fetchone()[0], 1)
        self.almacen.subir_local_rev.assert_called_once()
        self.assertEqual(self.pedir('GET'), (200, {'activa': True}))
        self.assertTrue(dato['requiere_sincronizacion'])
        self.db.execute("UPDATE plan_videos SET eliminado=1 WHERE product_id='14'")
        self.db.execute("UPDATE plan_videos SET fecha_plan=NULL,estado='por_planear' WHERE product_id='12'")
        self.assertEqual(self.pedir('POST')[1]['conservados'], 5)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM plan_videos WHERE eliminado=0').fetchone()[0], 4)
        self.assertIsNone(self.db.execute("SELECT fecha_plan FROM plan_videos WHERE product_id='12'").fetchone()[0])
        self.almacen.subir_local_rev.assert_called_once()
        self.bus.notificar_cambio.assert_called_once()

    def test_todas_las_paginas_mas_de_dos_mil(self):
        ids = [str(i) for i in range(1, 2002)]
        def pagina(_, ruta, q, body, **kwargs):
            self.assertEqual(q['origin'], 'SHOWCASE')
            n = int(q.get('page_token', '0'))
            return {**self.pagina(*ids[n:n+20]), 'total_count': len(ids),
                    'next_page_token': str(n+20) if n+20 < len(ids) else ''}
        self.api_shop.llamar.side_effect = pagina
        self.assertEqual(self.pedir('POST')[1]['creados'], 2001)
        self.assertEqual(self.api_shop.llamar.call_count, 101)
        self.assertEqual(self.db.execute('SELECT COUNT(DISTINCT product_id) FROM plan_videos').fetchone()[0], 2001)

    def test_cuenta_cambiada_o_paginacion_interrumpida_revierte_todo_y_se_puede_reintentar(self):
        anterior = {**self.pagina('10'), 'next_page_token': 'p', 'total_count': 2}
        self.api_shop.llamar.side_effect = [anterior, {**self.pagina('11'), 'next_page_token': 'p', 'total_count': 2}]
        self.assertEqual(self.pedir('POST')[0], 503)
        self.assertEqual(self.pedir('GET'), (200, {'activa': False}))
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM plan_videos').fetchone()[0], 0)
        def cambiar(*args, **kwargs):
            self.grant['open_id'] = 'otra-cuenta'
            return self.pagina('10')
        self.api_shop.llamar.side_effect = cambiar
        self.assertEqual(self.pedir('POST')[0], 409)
        self.assertEqual(self.pedir('GET'), (200, {'activa': False}))
        self.api_shop.llamar.side_effect = None
        self.api_shop.llamar.return_value = self.pagina('10')
        self.assertEqual(self.pedir('POST')[1]['creados'], 1)
        self.grant['open_id'] = 'cuenta-ensayo'
        self.assertFalse(self.pedir('GET')[1]['activa'])

    def test_la_sincronizacion_solo_agrega_novedades_de_la_cuenta_activada(self):
        self.api_shop.llamar.return_value = self.pagina()
        self.assertFalse(self.pedir('POST')[1]['requiere_sincronizacion'])
        self.assertIsNone(agenda_vitrina.reconciliar(self.db, {'99': ('Otro artículo',None)}, 'otro', AHORA))
        servicio = SimpleNamespace(sid=None, ahora=AHORA, cambios=0, alm=self.almacen, bus=self.bus,
                    _c=SimpleNamespace(ctx=SimpleNamespace(open_id=self.grant['open_id'])), _tx=lambda:self.db,
                    _leer_cursor=lambda clave: self.db.execute('SELECT valor FROM sync_cursores WHERE clave=?',
                        (clave,)).fetchone()[0], _leer=lambda q:self.db.execute(q), _encolar=Mock(),
                    _llamar=Mock(return_value=self.pagina('10')), _poner_cursor=_Sincronizador._poner_cursor, _avance=Mock())
        _Sincronizador._paso_vitrina(servicio)
        _Sincronizador._paso_vitrina(servicio)
        _Sincronizador._paso_vitrina(servicio)
        self.assertEqual([p[0] for p in self.db.execute('SELECT product_id FROM plan_videos')], ['10'])
        self.almacen.subir_local_rev.assert_called_once()
        self.bus.notificar_cambio.assert_called_once()
