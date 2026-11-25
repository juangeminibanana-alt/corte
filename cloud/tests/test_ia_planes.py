"""Planes compartidos, reintentos, aislamiento y atribución. Todos los datos son sintéticos."""
from concurrent.futures import ThreadPoolExecutor
import threading
import time
import unittest
import uuid
from unittest.mock import patch

from cloud.tests import test_rutas_publicaciones


RUTA = '/api/ia/planes'


def nueva():
    return str(uuid.uuid4())


GUION = {'gancho': 'Una prenda para hoy', 'tomas': ['Muestra la etiqueta'], 'texto': 'Descripción breve', 'descripcion': 'En la vitrina'}


def propuesta(_hub, minutos, objetivo, **_):
    def prenda(ident):
        return dict(producto_id=ident, nombre='Prenda ' + ident, guion=GUION.copy(), grabada=False)
    return dict(minutos=minutos, objetivo=objetivo, motor='reglas', propuestas=[prenda('123')], alternativas=[prenda('456')])


class PlanesHTTP(unittest.TestCase):
    def setUp(self):
        self.pub = test_rutas_publicaciones.RutasPublicacionesTests()
        self.pub.setUp()
        self.addCleanup(self.pub.doCleanups)
        self.web, self.hub = self.pub.web, self.pub.hub
        self.hub.almacen = self.hub.publicaciones_shop._almacen
        self.scope = self.pub.scope()
        self.motor = self.enterContext(patch('creatorhub.estudio_ia.generar_plan', side_effect=propuesta))

    def pedir(self, ruta=RUTA, cuerpo=None, cliente=None, cabeceras=None):
        return (cliente or self.web.owner).open(ruta, base_url=self.web.base,
            method='POST' if cuerpo is not None else 'GET', json=cuerpo,
            headers={**self.web.headers, **(self.scope if cabeceras is None else cabeceras)})

    def crear(self):
        datos = dict(minutos=60, objetivo='equilibrado', solicitud_id=nueva())
        r = self.pedir(cuerpo=datos)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        return datos, r.json

    def aprobar(self, plan):
        return self.pedir(RUTA + '/' + plan['id'], {'solicitud_id': nueva(), 'revision': plan['revision'], 'accion': 'aprobar'})

    def test_reintentos_historial_edicion_cruzada_y_cambio_de_cuenta(self):
        datos, plan = self.crear()
        ruta = RUTA + '/' + plan['id']
        self.assertEqual(self.pedir(cuerpo=datos).json, plan)
        self.assertEqual(self.motor.call_count, 1)
        self.assertEqual(self.pedir(cuerpo={**datos, 'minutos': 90}).status_code, 409)
        self.assertEqual(self.pedir().json['planes'][0]['id'], plan['id'])
        self.assertEqual(self.pedir(cliente=self.web.client).status_code, 401)
        self.assertEqual(self.pedir(cabeceras={}).status_code, 409)
        self.pub.grant['open_id'] = 'otro-espacio'
        self.assertEqual(self.pedir(ruta).status_code, 409)
        self.assertEqual(self.pedir(ruta, cabeceras=self.pub.scope()).status_code, 404)
        self.pub.grant['open_id'] = 'synthetic-creator'
        token = self.web.grant()['token']
        nativa = {**self.scope, 'Authorization': 'Bearer ' + token}
        cambio = {'solicitud_id': nueva(), 'revision': 1, 'accion': 'sustituir', 'producto_id': '123', 'reemplazo_id': '456'}
        segundo = self.pedir(ruta, cambio, self.web.client, nativa).json
        self.assertEqual(segundo['propuestas'][0]['producto_id'], '456')
        self.assertEqual(self.pedir(ruta, cambio).json['revision'], 2)
        self.assertEqual(self.aprobar(plan).status_code, 409)
        editada = self.pedir(ruta, {'solicitud_id': nueva(), 'revision': 2, 'accion': 'editar', 'producto_id': '456',
                                    'guion': {**GUION, 'texto': 'Mi guion editado'}}).json
        aprobada = self.aprobar(editada).json
        ultima = self.pedir(ruta, {'solicitud_id': nueva(), 'revision': aprobada['revision'], 'accion': 'grabada', 'producto_id': '456'}).json
        self.assertTrue(ultima['propuestas'][0]['grabada'])
        self.assertEqual(self.pedir(ruta, {**cambio, 'solicitud_id': nueva(), 'revision': ultima['revision']}).status_code, 409)
        self.assertEqual(self.pedir(ruta + '/resultados?dias=7').json['items'][0]['estado'], 'sin_publicar')
        self.assertEqual(self.pedir(ruta + '/resultados?dias=13').status_code, 422)
        self.assertEqual(self.pedir(ruta, cliente=self.web.client, cabeceras=nativa).json['historial'], ultima['historial'])

    def test_generacion_lenta_permite_leer_y_no_guarda_tras_cambiar_de_cuenta(self):
        redactando, continuar = threading.Event(), threading.Event()

        def lenta(*args, **kwargs):
            redactando.set()
            self.assertTrue(continuar.wait(5))
            return propuesta(*args, **kwargs)

        self.motor.side_effect = lenta
        datos = {'solicitud_id': nueva(), 'minutos': 60, 'objetivo': 'ventas'}
        with ThreadPoolExecutor(max_workers=1) as pool:
            futuro = pool.submit(self.pedir, RUTA, datos)
            try:
                self.assertTrue(redactando.wait(5))
                self.assertTrue(self.hub._candado_mutacion.acquire(timeout=2))
                try:
                    self.assertEqual(self.pedir().json['planes'], [])
                    self.pub.grant['open_id'] = 'otra-cuenta'
                finally:
                    self.hub._candado_mutacion.release()
            finally:
                continuar.set()
            self.assertEqual(futuro.result(timeout=5).status_code, 409)
        self.pub.grant['open_id'] = 'synthetic-creator'
        self.assertEqual(self.pedir().json['planes'], [])
        recuperado = self.pedir(cuerpo=datos)
        self.assertEqual(recuperado.status_code, 200)
        self.assertFalse(self.motor.call_args.kwargs['permitir_modelo'])
        self.assertEqual(self.pedir(cuerpo=datos).json['id'], recuperado.json['id'])
        self.assertEqual(len(self.pedir().json['planes']), 1)

    def test_modelo_se_reserva_una_vez_y_se_limita_sin_impedir_crear(self):
        for _ in range(13):
            self.crear()
        permisos = [llamada.kwargs['permitir_modelo'] for llamada in self.motor.call_args_list]
        self.assertEqual(permisos, [True] * 12 + [False])
        sin_cruce = self.pedir(cuerpo={'solicitud_id': nueva(), 'objetivo': 'ventas', 'cantidad': True, 'minutos': 60})
        self.assertEqual(sin_cruce.status_code, 422)

    def test_enfoque_opcional_trimado_forma_parte_de_la_misma_solicitud(self):
        datos = {'solicitud_id': nueva(), 'objetivo': 'muestras', 'minutos': 45, 'enfoque': '  Mostrar el ajuste  '}
        plan = self.pedir(cuerpo=datos).json
        self.assertEqual(plan['enfoque'], 'Mostrar el ajuste')
        self.assertEqual(self.motor.call_args.kwargs['enfoque'], 'Mostrar el ajuste')
        self.assertEqual(self.pedir(cuerpo={**datos, 'enfoque': 'Mostrar el ajuste'}).json['id'], plan['id'])
        self.assertEqual(self.pedir(cuerpo={**datos, 'enfoque': 'Diferente'}).status_code, 409)
        self.assertEqual(self.pedir(cuerpo={**datos, 'enfoque': 'x' * 281}).status_code, 422)
        self.assertEqual(self.motor.call_count, 1)

    def test_dos_dispositivos_no_sobrescriben_la_misma_revision_y_sigue_despues_de_reiniciar(self):
        from cloud.ia_planes import Planes
        from creatorhub.errores import ErrorDominio
        _, plan = self.crear()
        scope = self.scope['X-Corte-Cache-Scope']
        stores = [Planes(self.web.folder.name), Planes(self.web.folder.name)]
        def editar(n):
            cambio = {'solicitud_id': nueva(), 'accion': 'editar', 'revision': 1, 'producto_id': '123',
                      'guion': {**GUION, 'texto': 'Dispositivo ' + str(n)}}
            try:
                stores[n].modificar(scope, plan['id'], cambio)
            except ErrorDominio as exc:
                return exc.http
            return 200
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(editar, [0, 1])), [200, 409])
        guardado = Planes(self.web.folder.name).listar(scope)['planes'][0]
        self.assertEqual(guardado['revision'], 2)
        self.assertEqual(len(guardado['historial']), 2)

    def test_reanudacion_de_una_generacion_interrumpida_no_consume_dos_inferencias(self):
        from cloud.ia_planes import Planes
        scope = self.scope['X-Corte-Cache-Scope']
        datos = {'solicitud_id': nueva(), 'objetivo': 'ventas', 'minutos': 60}
        store = Planes(self.web.folder.name)
        def interrumpida(*_, **kw):
            self.assertTrue(kw['permitir_modelo'])
            raise OSError('Interrupción simulada')
        with self.assertRaises(OSError):
            store.crear(scope, datos, interrumpida)
        def recuperada(minutos, objetivo, **kw):
            self.assertFalse(kw['permitir_modelo'])
            return propuesta(None, minutos, objetivo, **kw)
        guardado = Planes(self.web.folder.name).crear(scope, datos, recuperada)
        self.assertEqual(store.crear(scope, datos, interrumpida)['id'], guardado['id'])

    def test_vinculo_validado_y_venta_del_video_no_de_toda_la_prenda(self):
        _, plan = self.crear()
        base = {**test_rutas_publicaciones.VIDEO, 'confirmar': True, 'plan_ia_id': plan['id']}
        self.assertEqual(self.pub.request('POST', 'publicar', cabeceras=self.scope, json=base).status_code, 409)
        self.aprobar(plan)
        self.assertEqual(self.pub.request('POST', 'publicar', cabeceras=self.scope, json={**base, 'product_id': '999'}).status_code, 409)
        self.pub.cliente.llamar.return_value = {'video': {'id': '789'}}
        recibo = self.pub.request('POST', 'publicar', cabeceras=self.scope, json=base)
        self.assertEqual(recibo.status_code, 200, recibo.get_data(as_text=True))
        self.assertEqual(self.pub.request('POST', 'publicar', cabeceras=self.scope, json=base).json, recibo.json)
        self.assertEqual(self.pub.cliente.llamar.call_count, 1)
        desde = int(time.time()) - 8 * 86400
        hoy = int(time.time())
        with self.hub.almacen.escritor() as db:
            db.execute('INSERT INTO videos_tiktok(video_id,creado_at,visto_at,primera_vez_at,actualizado_at) VALUES(?,?,?,?,?)',
                       ('789', desde, hoy, hoy, hoy))
            db.execute("INSERT INTO sync_ejecuciones(sync_id,tipo,origen,estado,iniciada_at) VALUES(1,'incremental','usuario','ok',?)", (hoy,))
            db.execute("INSERT INTO sync_pasos(sync_id,paso,orden,estado,terminado_at) VALUES(1,'ordenes',1,'ok',?)", (hoy,))
            for n, (vid, prenda, fecha) in enumerate([('789','123',desde), ('789','456',desde), ('999','123',desde), ('789','123',hoy)]):
                oid = 'order-' + str(n)
                db.execute("INSERT INTO ordenes(order_id,creada_at,estado,huella,actualizado_at) VALUES(?,?,'SETTLED','ok',?)",
                           (oid, fecha, hoy))
                db.execute("INSERT INTO orden_lineas(order_id,linea_n,product_id,tipo_contenido,content_id,cantidad,moneda,"
                           "com_estimada_centavos,com_real_centavos) VALUES(?,0,?,'VIDEO',?,1,'MXN',150,130)", (oid, prenda, vid))
        meta = RUTA + '/' + plan['id'] + '/resultados?dias='
        siete = self.pedir(meta + '7').json['items'][0]
        self.assertEqual((siete['estado'], siete['video_id'], siete['pedidos'], siete['comision_liquidada_centavos']),
                         ('completo', '789', 1, 130))
        catorce = self.pedir(meta + '14').json['items'][0]
        self.assertEqual((catorce['estado'], catorce['pedidos'], catorce['comision_estimada_centavos']), ('en_curso', 2, 300))

    def test_reprogramacion_idempotente_y_cancelacion_no_adjudican_ventas(self):
        from creatorhub.tiktok.agenda_publicaciones import AgendaPublicaciones
        self.hub.agenda_shop = AgendaPublicaciones(self.hub.publicaciones_shop, self.hub.almacen, lambda: 123456)
        _, plan = self.crear()
        self.aprobar(plan)
        base = {**test_rutas_publicaciones.VIDEO, 'confirmar': True, 'plan_ia_id': plan['id'], 'programada_at': 123800}
        def accion(ruta, body):
            return self.pub.request('POST', ruta, cabeceras=self.scope, json=body)
        cita = accion('agenda', base)
        self.assertEqual(cita.status_code, 200, cita.get_data(as_text=True))
        self.assertEqual(accion('agenda', base).json, cita.json)
        ruta = RUTA + '/' + plan['id'] + '/resultados'
        self.assertEqual(self.pedir(ruta).json['items'][0]['estado'], 'programada')
        accion('agenda/' + cita.json['id'] + '/cancelar', {})
        ultima = self.pedir(ruta).json['items'][0]
        self.assertEqual((ultima['estado'], ultima['pedidos']), ('cancelada', None))

    def test_una_publicacion_previa_no_se_puede_adjudicar_a_un_plan_nuevo(self):
        datos = {**test_rutas_publicaciones.VIDEO, 'confirmar': True}
        self.pub.cliente.llamar.return_value = {'video': {'id': '789'}}
        self.pub.request('POST', 'publicar', cabeceras=self.scope, json=datos)
        _, plan = self.crear()
        self.aprobar(plan)
        resultado = self.pub.request('POST', 'publicar', cabeceras=self.scope, json={**datos, 'plan_ia_id': plan['id']})
        self.assertEqual(resultado.status_code, 409)
        self.assertEqual(self.pedir(RUTA + '/' + plan['id'] + '/resultados').json['items'][0]['estado'], 'sin_publicar')
