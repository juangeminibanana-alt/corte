"""Datos sintéticos de dos catálogos y respuestas de modelo simuladas, sin red."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hub'))
from creatorhub.almacen import crear_almacen
from creatorhub.comun import epoch_de_fecha_local
from creatorhub.errores import ErrorDominio
from creatorhub.estudio_ia import generar_plan
from creatorhub.guiones_vertex import completar_guiones


class EstudioIATests(unittest.TestCase):
    def setUp(self):
        self.ahora = epoch_de_fecha_local('2026-11-20')
        carpeta = tempfile.TemporaryDirectory()
        self.addCleanup(carpeta.cleanup)
        reloj = SimpleNamespace(ahora=lambda: self.ahora, monotonico=lambda: 0)
        self.db = crear_almacen(str(Path(carpeta.name) / 'cuenta.sqlite'), reloj)
        self.addCleanup(self.db.cerrar)
        self.hub = SimpleNamespace(almacen=self.db, reloj=reloj)
        with self.db.escritor() as db:
            db.executemany('INSERT INTO productos(product_id,titulo,con_inventario,actualizado_at) VALUES(?,?,?,1)',
                           [('100', 'Chamarra para hombre', 1), ('200', 'Botines con cierre', 1),
                            ('300', 'Pantalones del catálogo', 1), ('400', 'Chaqueta sin inventario', 0)])
            db.execute("INSERT INTO muestras(application_id,product_id,main_order_id,estado_api,clase,subestado,"
                       "clase_desde_at,primera_vez_at,huella,actualizado_at) "
                       "VALUES('1234','200','pedido-muestra','READY','debe_video','por_grabar',1,1,'demo',1)")
            db.execute("INSERT INTO cumplimientos(fulfillment_id,application_id,product_id,estado,fecha_limite_at,"
                       "huella,actualizado_at) VALUES('5678','1234','200','PENDING',?,'demo',1)", (self.ahora + 86400,))

    def venta(self, oid, pid='100', estado='SETTLED', estimada=1000, real=700,
              at=None, moneda='MXN', reembolsadas=0):
        with self.db.escritor() as db:
            db.execute('INSERT INTO ordenes(order_id,creada_at,estado,huella,actualizado_at) VALUES(?,?,?,?,?)',
                       (oid, self.ahora - 1 if at is None else at, estado, 'completa', self.ahora))
            db.execute('INSERT INTO orden_lineas(order_id,linea_n,product_id,cantidad,reembolsadas,moneda,'
                       'com_estimada_centavos,com_real_centavos,tipo_contenido,content_id) '
                       "VALUES(?,0,?,2,?,?,?,?,'VIDEO','123456')", (oid, pid, reembolsadas, moneda, estimada, real))

    def plan(self, **kw):
        return generar_plan(self.hub, 60, kw.pop('objetivo', 'equilibrado'), permitir_modelo=False, **kw)

    def test_plan_balancea_muestra_y_venta_con_cifras_reales(self):
        self.venta('real')
        self.venta('pendiente', estado='To-SETTLE', estimada=350, real=None, reembolsadas=1)
        self.venta('sin-pagar', estado='AWAITING PAYMENT')
        self.venta('pedido-muestra')
        self.venta('reembolso', reembolsadas=2)
        self.venta('fuera-del-periodo', at=epoch_de_fecha_local('2026-10-22', 0) - 1)
        self.venta('futuro', at=self.ahora + 1)
        self.venta('agotada', pid='400')
        plan = self.plan()
        self.assertEqual(plan['motor'], 'reglas')
        self.assertEqual([p['producto_id'] for p in plan['propuestas']], ['200', '100'])
        muestra, exito = plan['propuestas']
        self.assertEqual(muestra['evidencia']['fecha_limite_at'], self.ahora + 86400)
        self.assertIn('21/11', muestra['motivo'])
        self.assertEqual(exito['evidencia'], {'pedidos': 2, 'unidades': 3, 'videos': 1,
            'comision_estimada_centavos': 1350, 'comision_liquidada_centavos': 700, 'fecha_limite_at': None})
        self.assertNotEqual(muestra['guion']['gancho'], exito['guion']['gancho'])
        self.assertEqual(self.plan(objetivo='ventas', cantidad=1)['propuestas'][0]['producto_id'], '100')
        self.assertEqual(self.plan(objetivo='ventas', cantidad=1)['alternativas'][0]['producto_id'], '200')

    def test_producto_explicito_y_datos_desconocidos(self):
        self.venta('otra-moneda', moneda='USD')
        plan = self.plan(cantidad=1, producto_id='300')
        self.assertEqual(plan['propuestas'][0]['producto_id'], '300')
        self.assertIn('no registra', plan['propuestas'][0]['motivo'])
        venta, = [f for f in plan['alternativas'] if f['producto_id'] == '100']
        self.assertIsNone(venta['evidencia']['comision_estimada_centavos'])
        self.assertIsNone(venta['evidencia']['comision_liquidada_centavos'])
        with self.assertRaises(ErrorDominio):
            self.plan(producto_id='99999')

    def test_filtro_limites_y_modelo_apagado_sin_red(self):
        with patch('creatorhub.estudio_ia.completar_guiones') as modelo:
            plan = self.plan(excluir=['200'])
            self.assertEqual(plan['propuestas'], [])
            self.plan()
            modelo.assert_not_called()
        for kw in ({'objetivo': 'otro'}, {'cantidad': True}, {'cantidad': 4}, {'excluir': '200'}):
            with self.assertRaises(ErrorDominio):
                self.plan(**kw)

    def test_vertex_recibe_solo_titulo_y_marca_motor_real_tras_validar(self):
        self.venta('pedido-secreto')
        scripts = [{'posicion': i, 'gancho': f'Gancho {i}', 'tomas': ['Plano frontal'], 'texto': 'Texto.',
                    'descripcion': 'Ficha.'} for i in (1, 0)]
        resposta = {'candidates': [{'finishReason': 'STOP', 'content': {'parts': [{'text': json.dumps(scripts)}]}}]}
        with patch.dict(os.environ, {'CORTE_IA_VERTEX_PROJECT': 'prueba-123'}), \
                patch('creatorhub.guiones_vertex._generar', return_value=resposta) as enviar:
            plan = generar_plan(self.hub, 30, 'ventas')
            self.assertEqual(plan['motor'], 'gemini')
            self.assertEqual(plan['propuestas'][0]['guion']['gancho'], 'Gancho 0')
            proyecto, payload = enviar.call_args.args
            self.assertEqual(proyecto, 'prueba-123')
            self.assertEqual(json.loads(payload['contents'][0]['parts'][0]['text']),
                             {'minutos_por_grabacion': 15, 'productos': [
                                 {'posicion': 0, 'titulo': 'Chamarra para hombre'},
                                 {'posicion': 1, 'titulo': 'Botines con cierre'}]})

    def test_respuesta_incompleta_duplicada_o_bloqueada_usa_reglas(self):
        ficha = [{'nombre': 'Gorra'}]
        respuestas = ({'error': 'x'}, {}, {'candidates': [{'finishReason': 'SAFETY'}]},
                      {'candidates': [{'finishReason': 'STOP', 'content': {'parts': [{'text': '[]'}]}}]})
        with patch.dict(os.environ, {'CORTE_IA_VERTEX_PROJECT': 'prueba-123'}):
            for respuesta in respuestas:
                with patch('creatorhub.guiones_vertex._generar', return_value=respuesta):
                    self.assertIsNone(completar_guiones(ficha, 15))
            with patch('creatorhub.guiones_vertex._generar', side_effect=TimeoutError):
                self.assertIsNone(completar_guiones(ficha, 15))
