"""Horario de México, consentimiento y recuperación de los borradores del estudio."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from datetime import datetime
import unittest
from unittest.mock import Mock

from cloud.tests import test_ia_planes
from creatorhub.comun import TZ_MX


def instante(hora, dia=22):
    return int(datetime(2026, 11, dia, hora // 100, hora % 100, tzinfo=TZ_MX).timestamp())


class RutinaDiaria(unittest.TestCase):
    def setUp(self):
        self.planes = test_ia_planes.PlanesHTTP()
        self.planes.setUp()
        self.addCleanup(self.planes.doCleanups)
        self.hub = self.planes.hub
        self.servicio = self.planes.web.app.extensions['ia_rutina']
        self.ahora = instante(730)
        self.servicio.store.ahora = lambda: self.ahora
        self.servicio.resolver = Mock(side_effect=lambda uid, __: nullcontext(self.hub))
        self.servicio.generar = Mock(side_effect=test_ia_planes.propuesta)
        self.ruta = '/api/ia/planes/rutina'
        self.config = {'activa': True, 'hora_local': '08:00', 'minutos': 30, 'cantidad': 2,
                       'objetivo': 'ventas', 'revision': 0}

    def estado(self):
        return self.planes.pedir(self.ruta).json

    def cambiar(self, **kw):
        return self.planes.pedir(self.ruta, {**self.config, **kw})

    def test_consentimiento_misma_hora_y_despues_de_desactivar(self):
        self.assertIsNone(self.servicio._hilo)
        self.assertFalse(self.estado()['activa'])
        self.servicio.tick()
        self.servicio.resolver.assert_not_called()
        self.assertEqual(self.cambiar(hora_local='25:00').status_code, 422)
        self.assertEqual(self.cambiar().json['proxima_at'], instante(800))
        self.assertEqual(self.cambiar().json['revision'], 1)
        self.assertEqual(self.cambiar(cantidad=1).status_code, 409)
        self.ahora = instante(759)
        self.servicio.tick()
        self.servicio.generar.assert_not_called()
        self.ahora = instante(800)
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: self.servicio.tick(), range(2)))
        self.assertEqual(self.servicio.generar.call_count, 1)
        plan = self.planes.pedir().json['planes'][0]
        self.assertEqual((plan['origen'], plan['estado']), ('rutina','borrador'))
        self.assertEqual(self.estado()['ultimo_plan_id'], plan['id'])
        self.assertEqual(self.estado()['proxima_at'], instante(800,23))
        self.cambiar(revision=1, activa=False)
        self.ahora = instante(1000,23)
        self.servicio.tick()
        self.assertEqual(self.servicio.generar.call_count, 1)
        self.assertFalse(self.hub.publicaciones_shop._cliente.llamar.called)

    def test_cambio_de_cuenta_revocacion_y_reinicio(self):
        self.cambiar()
        self.ahora = instante(800)
        self.planes.pub.grant['open_id'] = 'otra-cuenta'
        self.servicio.tick()
        self.assertEqual(self.servicio.generar.call_count, 0)
        self.ahora = instante(810)
        self.planes.pub.grant['open_id'] = 'synthetic-creator'
        self.servicio.resolver.return_value = None
        self.servicio.resolver.side_effect = None
        self.servicio.tick()
        self.assertEqual(self.servicio.generar.call_count, 0)
        self.ahora = instante(820)
        self.servicio.resolver.side_effect = lambda *_: nullcontext(self.hub)
        self.servicio.tick()
        plan = self.estado()['ultimo_plan_id']
        with self.servicio.store.conexion(True) as db:
            # Simula un reinicio tras guardar el plan y antes de avanzar la rutina.
            db.execute('UPDATE rutinas SET ultima_fecha=NULL,ultimo_plan_id=NULL,reintentar=0,proxima=?', (instante(800),))
        self.servicio.tick()
        self.assertEqual(self.estado()['ultimo_plan_id'], plan)
        self.assertEqual(self.servicio.generar.call_count, 1)
        self.servicio.store.borrar_titular(self.servicio.scopes(self.planes.web.claims)['owner_scope'])
        self.assertFalse(self.estado()['activa'])
        self.assertEqual(self.planes.pedir().json['planes'], [])

    def test_solo_proxima_manana_y_reinicio_antes_del_horario(self):
        self.ahora = instante(815)
        self.assertEqual(self.cambiar().json['proxima_at'], instante(800,23))
        self.ahora = instante(715,24)
        self.servicio.tick()
        self.servicio.generar.assert_not_called()
        self.assertEqual(self.estado()['proxima_at'], instante(800,24))
        self.ahora = instante(805,24)
        self.servicio.tick()
        self.assertEqual(self.estado()['ultima_fecha'], '2026-11-24')
