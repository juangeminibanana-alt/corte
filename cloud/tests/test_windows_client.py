"""Pruebas de cliente Windows con SQLite real y transporte sintético."""
from __future__ import annotations
import json
import http.client
import contextlib
import hashlib
import base64
from urllib.parse import urlsplit, parse_qs
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import Mock
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'hub'))
from creatorhub.almacen import crear_almacen
from creatorhub.api.servidor import ServidorLocal
from creatorhub.api.sesion import GestorSesiones
from creatorhub.boveda import BovedaDpapi
from creatorhub.cliente_nativo import ClienteNativo, CacheNativa, DespachadorNativo, HttpsCorte, SinRed, codificar, respuesta, ORIGEN
from creatorhub.config import rutas_para
from creatorhub.eventos import crear_bus
from creatorhub.interfaces import CTX_UI
from creatorhub.local import crear_estado_local
from creatorhub.reloj import crear_reloj
from creatorhub.plataforma.windows.actualizacion_flutter import adoptar_sesion, importar_cola
from creatorhub.plataforma.windows.carga_video import limite_archivo
from creatorhub.plataforma.windows import navegacion
from creatorhub.plataforma.windows.js_api import ApiPywebview
from creatorhub.plataforma.windows.visor_publicacion import url_publicacion


class NavegacionPautaTests(unittest.TestCase):
    def test_reproductor_recibido_de_tiktok_corresponde_al_video(self):
        player = 'https://www.tiktok.com/player/v1/7654321'
        self.assertEqual(url_publicacion('7654321', player), player)
        self.assertIsNone(url_publicacion('7654321', player + '9'))
        self.assertIsNone(url_publicacion('7654321', player + '?otro=1'))

    def test_abrir_destinos_oficiales_en_navegador_del_sistema(self):
        shell = Mock()
        api = ApiPywebview(shell)
        abrir = Mock()
        nav = navegacion.Navegacion('http://127.0.0.1:12345', abrir)
        for url in ('https://www.tiktok.com/promote/web/main', 'https://ads.tiktok.com/i18n/dashboard',
                    'https://ads.tiktok.com/resources/help/article/how-to-request-gmv-max-authorization-for-tiktok-accounts?lang=es',
                    'https://business-api.tiktok.com/portal/docs?id=1822001168512129'):
            self.assertTrue(api.abrir_externo(url))
            shell.abrir_url.assert_called_once_with(url)
            shell.abrir_url.reset_mock()
            args = types.SimpleNamespace(Uri=url, Handled=False)
            nav.al_pedir_ventana(None, args)
            self.assertTrue(args.Handled)
            abrir.assert_called_once_with(url)
            abrir.reset_mock()
            self.assertEqual(navegacion.decidir_navegacion(url, nav.origen), navegacion.ABRIR_FUERA)

    def test_permite_solo_la_ruta_exacta_de_ads_y_solo_fuera(self):
        for url in ('https://business-api.tiktok.com/portal/docs?id=otro',
                    'https://ads.tiktok.com/resources/help/article/how-to-request-gmv-max-authorization-for-tiktok-accounts?lang=es&next=otro'):
            self.assertFalse(navegacion.url_externa_permitida(url))
        panel = 'https://ads.tiktok.com/i18n/dashboard'
        self.assertEqual(navegacion.decidir_marco(panel), navegacion.CANCELAR)
        for url in (panel + '?next=otro', panel + '#pago', panel + '/', panel.replace('dashboard', 'login'),
                    panel.replace('https:', 'http:'), panel.replace('.com/', '.com:444/'),
                    panel.replace('ads.', 'usuario@ads.'), panel.replace('.com/', '.com.otro.test/')):
            with self.subTest(url=url):
                self.assertEqual(navegacion.decidir_ventana_nueva(url), navegacion.CANCELAR)


class WindowsClientTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        rutas = rutas_para('real', self.folder.name)
        self.reloj = crear_reloj()
        self.bus = crear_bus()
        self.db = crear_almacen(rutas.db, self.reloj)
        local = crear_estado_local(self.db, self.bus, self.reloj)
        local.sembrar()
        self.hub = types.SimpleNamespace(rutas=rutas, reloj=self.reloj, bus=self.bus, local=local,
                                          boveda=BovedaDpapi(None, {'open_id': 'synthetic-account'}), abrir_url=Mock())
        self.transport = Mock()
        self.transport.pedir.side_effect = AssertionError('Unexpected network call')
        self.vault = BovedaDpapi(None, {'native_token': 'corte_native_v1_' + 'a' * 43,
                                      'expires_at': int(time.time()) + 3600})
        self.client = ClienteNativo(self.hub, self.transport, self.vault)

    def tearDown(self):
        self.client.detener()
        self.db.cerrar()
        self.folder.cleanup()

    def iniciar_en_edge(self):
        self.client._limpiar_credencial()
        self.client.abrir = self.hub.abrir_url
        self.assertTrue(self.client.conectar()['connecting'])
        return urlsplit(self.hub.abrir_url.call_args.args[0])

    def consultar_loopback(self, puerto, ruta, headers=None):
        with contextlib.closing(http.client.HTTPConnection('127.0.0.1', puerto, timeout=2)) as conexion:
            conexion.request('GET', ruta, headers=headers or {})
            with conexion.getresponse() as res:
                res.read()
                return res.status, dict(res.getheaders())

    def snapshot(self):
        return {'version_esquema': 1, 'muestras': [], 'imagenes': [],
                'local': self.client.local.exportar()}

    def test_actualizacion_importa_sesion_de_flutter_una_vez_y_respeta_cierre(self):
        secure = Path(self.hub.rutas.raiz, 'flutter_client', 'secure')
        secure.mkdir(parents=True)
        datos = {'owner_uid': 'owner', 'token': 'corte_native_v1_' + 'z' * 43,
                 'expires_at': int(time.time()) + 900, 'device_id': 'd' * 16}
        (secure / 'device.dpapi').write_bytes(b'd')
        (secure / 'owner.dpapi').write_bytes(b'o')
        dpapi = types.ModuleType('dpapi')
        dpapi.desproteger = lambda d, salt: codificar(datos) if d == b'd' else b'owner'
        with patch.dict(sys.modules, {'creatorhub.cripto.dpapi': dpapi}), patch('creatorhub.cripto.dpapi', dpapi, create=True):
            adoptar_sesion(self.hub.rutas.raiz, self.client.cache, self.vault)
        self.assertEqual(self.client.token(), datos['token'])
        self.assertEqual(self.client.cache.meta('owner_uid'), 'owner')
        self.client._limpiar_credencial()
        adoptar_sesion(self.hub.rutas.raiz, self.client.cache, self.vault)
        self.assertFalse(self.client.token())
        self.client.cache.meta('sesion_flutter_adoptada', '')
        self.vault.mutar(lambda d: d.update(native_token='old', expires_at=int(time.time())+3600))
        (secure / 'device.dpapi.deleted').touch()
        adoptar_sesion(self.hub.rutas.raiz, self.client.cache, self.vault)
        self.assertFalse(self.client.token())

    def verificar_espacio(self, scope):
        sesion = {'authenticated': True, 'owner_scope': 'd' * 64, 'cache_scope': scope,
                  'owner': {'uid': 'owner'}, 'username': 'creador'}
        self.transport.pedir.side_effect = [respuesta(sesion), respuesta(self.snapshot())]
        self.client.remoto('GET', '/api/native/session')
        self.assertTrue(self.client._actualizar_copia())
        self.transport.pedir.side_effect = None
        return sesion

    def test_cola_flutter_preserva_conflictos_y_no_reencola_tras_acuse(self):
        scope = 'a' * 64
        op = {'op_id': 'ejemplo', 'tipo': 'nota.editar'}
        folder = Path(self.folder.name)
        outbox = folder / ('corte.data.' + scope + '.outbox.json')
        outbox.write_bytes(codificar({'version': 1, 'cache_scope': scope, 'ops': [
            {'op': op, 'estado': 'conflicto', 'resultado': {'estado': 'conflicto'}}]}))
        importar_cola(self.client.cache, scope, folder)
        self.assertEqual(self.client.cache.pendientes(), [])
        self.assertEqual(self.client.cache.pendientes(todos=True, scope=scope), [op])
        self.client.cache.confirmar([{'op_id': 'ejemplo', 'estado': 'aplicada'}], scope=scope)
        importar_cola(self.client.cache, scope, folder)
        self.assertEqual(self.client.cache.pendientes(todos=True, scope=scope), [])
        self.assertTrue(outbox.exists())

    def test_subida_reenvia_bytes_sin_serializar_y_liga_el_scope(self):
        path = '/api/publicaciones/shop/archivo/' + 'c' * 40 + '/partes/2'
        scope = 'a' * 64
        dispatcher = DespachadorNativo(self.client, Mock())
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'recibida': 2})
        data = bytes(range(256)) * 2048
        res = dispatcher.despachar('PUT', path, '', {'content-type': 'application/octet-stream',
                                   'x-corte-cache-scope': scope}, data, CTX_UI)
        self.assertEqual(res.status, 200)
        args, kwargs = self.transport.pedir.call_args
        self.assertEqual((args[2], kwargs), (data, {'scope': scope, 'tipo': 'application/octet-stream'}))
        self.assertGreater(limite_archivo('PUT', path), len(data))
        self.assertIsNone(limite_archivo('PUT', path + '/extra'))
        self.transport.pedir.reset_mock()
        self.assertEqual(dispatcher.despachar('PUT', path, '', {'content-type': 'application/json'}, data, CTX_UI).status, 415)
        self.transport.pedir.assert_not_called()

    def test_webview_entrega_video_mayor_de_256kb_solo_en_la_ruta_de_carga(self):
        sesion = GestorSesiones()
        servidor = ServidorLocal(DespachadorNativo(self.client, Mock()), sesion, Mock(), Mock(), 0)
        servidor.iniciar()
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'file_id': 'simulado'})
        tipo = 'multipart/form-data; boundary=separador'
        partes = b'--separador\r\nContent-Disposition: form-data; name="archivo"; filename="test.mp4"\r\n\r\n'
        datos = partes + bytes(512 * 1024) + b'\r\n--separador--\r\n'
        headers = {'Content-Type': tipo, 'X-CH-Hub': '1', 'X-Corte-Cache-Scope': 'f'*64,
                   'Origin': f'http://127.0.0.1:{servidor.puerto}', 'Cookie': 'ch_s=' + sesion.nueva_sesion()}
        try:
            for ruta, status in (('/api/publicaciones/shop/archivo', 200), ('/api/publicaciones/shop/publicar', 413)):
                conn = http.client.HTTPConnection('127.0.0.1', servidor.puerto, timeout=10)
                try:
                    conn.request('POST', ruta, datos, headers)
                    result = conn.getresponse()
                    self.assertEqual(result.status, status)
                    result.read()
                finally:
                    conn.close()
            args, kw = self.transport.pedir.call_args
            self.assertEqual(args[2], datos)
            self.assertEqual(kw, {'scope': 'f'*64, 'tipo': tipo})
            self.transport.pedir.assert_called_once()
        finally:
            servidor.detener()

    def test_webview_entrega_foto_grande_solo_al_comentario_y_con_su_alcance(self):
        sesion = GestorSesiones()
        servidor = ServidorLocal(DespachadorNativo(self.client, Mock()), sesion, Mock(), Mock(), 0)
        servidor.iniciar()
        self.addCleanup(servidor.detener)
        ruta = '/api/comunidad/comentarios/hilos/.ticket.test/mensajes'
        datos = codificar({'comentario_id': 'padre', 'imagen': {'mime': 'image/jpeg', 'base64': 'A' * 350_000}})
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'ok': True})
        headers = {'Content-Type': 'application/json', 'X-CH-Hub': '1',
                   'Origin': f'http://127.0.0.1:{servidor.puerto}', 'Cookie': 'ch_s=' + sesion.nueva_sesion()}
        for recurso, alcance, status in [(ruta, 'f'*64, 413), (ruta + '/foto', '', 409), (ruta + '/foto', 'f'*64, 200)]:
            with contextlib.closing(http.client.HTTPConnection('127.0.0.1', servidor.puerto, timeout=10)) as conn:
                conn.request('POST', recurso, datos, {**headers, 'X-Corte-Cache-Scope': alcance})
                with conn.getresponse() as result:
                    self.assertEqual(result.status, status)
                    result.read()
        self.transport.pedir.assert_called_once()
        args, kw = self.transport.pedir.call_args
        self.assertEqual(args[2], datos)
        self.assertEqual(kw, {'scope': 'f'*64})

    def test_preferencia_compartida_y_aviso_solo_acusado_despues_de_mostrar(self):
        scope = 'a' * 64
        self.transport.pedir.side_effect = [respuesta({'cache_scope': scope}), respuesta({'enabled': True})]
        r = DespachadorNativo(self.client, Mock()).despachar('POST', '/api/native/sales_notifications', '', {},
                                                            codificar({'enabled': True}), CTX_UI)
        self.assertEqual(json.loads(r.cuerpo), {'supported': True, 'enabled': True, 'permission': 'concedido'})
        self.assertEqual(self.transport.pedir.call_args.kwargs['scope'], scope)
        self.hub.ganchos = Mock()
        event = {'ruta': '#/ventas', 'id': '23', 'titulo': 'Nueva venta', 'texto': 'Ejemplo'}
        for visible in (False, True, True):
            self.hub.ganchos.mostrar_venta.return_value = visible
            self.transport.pedir.side_effect = [respuesta({'enabled': True}), respuesta({'items': [event]}),
                                                respuesta({'acked': 1})]
            self.client._avisar_venta({'cache_scope': scope})
            self.assertEqual(self.transport.pedir.call_args.args[1], '/api/push/ack' if visible else '/api/push/events')
        self.assertEqual(self.hub.ganchos.mostrar_venta.call_count, 2)

    def test_lectura_producto_local_guardada_solo_en_el_scope_de_la_ficha(self):
        scope = 'c' * 64
        dp = DespachadorNativo(self.client, Mock())
        headers = {'x-corte-cache-scope': scope}
        self.transport.pedir.side_effect = [respuesta({'cache_scope': 'a' * 64}),
                                           respuesta({'cache_scope': scope}), respuesta({'rev': 3})]
        with patch('creatorhub.productos_publicos.obtener_producto_publico', return_value={'resenas': {}}) as captura:
            self.assertEqual(dp.despachar('POST', '/api/productos/42/extraer', '', headers, b'{"rev":2}', CTX_UI).status, 409)
            captura.assert_not_called()
            self.assertEqual(dp.despachar('POST', '/api/productos/42/extraer', '', headers, b'{"rev":2}', CTX_UI).status, 200)
        args, kw = self.transport.pedir.call_args
        self.assertEqual(args[:2], ('PUT', '/api/productos/42/evidencia'))
        self.assertEqual((json.loads(args[2]), kw['scope']), ({'rev': 2, 'resenas': {}}, scope))

    def test_sesion_de_interfaz_proyecta_solo_rol_y_scopes(self):
        dp = DespachadorNativo(self.client, Mock())
        privado = {'authenticated': True, 'owner': {'uid': 'private'}, 'device_id': 'private',
                   'cache_scope': 'a' * 64, 'tiktok_open_id': 'private'}
        self.transport.pedir.side_effect = [respuesta(privado), respuesta({
            **privado, 'espacio_creador': True, 'integraciones': {'metricas': True, 'dato_privado': 'private'}})]
        a = json.loads(dp.despachar('GET', '/api/cloud/session', '', {}, b'', CTX_UI).cuerpo)
        b = json.loads(dp.despachar('GET', '/api/cloud/session', '', {}, b'', CTX_UI).cuerpo)
        self.assertEqual(a, {'cloud': True, 'authenticated': True, 'cache_scope': 'a' * 64})
        self.assertTrue(b['espacio_creador'])
        self.assertEqual(b['integraciones'], dict(metricas=True, pedidos=False, publicaciones=False, gestion_videos=False))
        self.assertNotIn('private', json.dumps(b))

    def test_cambio_o_desconexion_shop_no_reutiliza_la_copia_de_otro_alcance(self):
        self.client.cache.guardar('/api/videos', respuesta({'items': ['legacy']}))
        session = {'authenticated': True, 'owner_scope': 'd' * 64}
        self.transport.pedir.side_effect = [respuesta({**session, 'cache_scope': 'a' * 64}),
                                           respuesta({**session, 'cache_scope': 'b' * 64}), respuesta(session)]
        self.client.sesion_interfaz()
        self.assertIsNone(self.client.copia.leer('/api/videos'))
        self.client.copia.guardar('/api/videos', respuesta({'items': ['solo-A']}))
        self.client.sesion_interfaz()
        self.assertIsNone(self.client.copia.leer('/api/videos'))
        self.client.copia.guardar('/api/videos', respuesta({'items': ['solo-B']}))
        self.client.sesion_interfaz()
        self.assertIsNone(self.client.copia.leer('/api/videos'))

    def test_state_never_exposes_token_or_proof_and_401_really_clears_auth(self):
        self.assertTrue(self.client.estado()['authenticated'])
        self.assertNotIn('corte_native_v1_', json.dumps(self.client.estado()))
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'error': {'codigo': 'sesion_invalida'}}, 401)
        self.client.remoto('GET', '/api/native/session')
        self.assertFalse(self.client.estado()['authenticated'])
        self.assertFalse(self.client.token())

    def test_tiktok_403_is_not_a_device_logout(self):
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'error': {'codigo': 'sin_permiso_tiktok'}}, 403)
        self.client.remoto('POST', '/api/sync', {})
        self.assertTrue(self.client.estado()['authenticated'])

    def test_late_401_cannot_clear_newly_approved_credential(self):
        def approve_while_old_request_is_inflight(*args):
            self.vault.mutar(lambda d: d.update(native_token='corte_native_v1_' + 'b' * 43))
            return respuesta({'error': {'codigo': 'sesion_nativa_invalida'}}, 401)
        self.transport.pedir.side_effect = approve_while_old_request_is_inflight
        self.client.remoto('GET', '/api/session')
        self.assertTrue(self.client.estado()['authenticated'])
        self.assertTrue(self.client.token().endswith('b' * 43))

    def test_temporary_identity_outage_keeps_pending_pkce_request(self):
        self.iniciar_en_edge()
        pendiente = self.client.pending
        pendiente.resultado = 's' * 43
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'error': {'codigo': 'identidad_no_disponible'}}, 503)
        self.client._consultar_autorizacion()
        self.assertIs(self.client.pending, pendiente)
        self.assertEqual(self.transport.pedir.call_args.args[1], '/api/native/auth/windows/exchange')

    def test_native_file_import_reads_selected_json_and_sends_only_organization(self):
        payload = {'formato': 'corte-local', 'version': 1, 'planes': [], 'notas': [],
                   'app_secret': 'must-never-be-forwarded'}
        self.transport.pedir.side_effect = [respuesta({'tiktok_open_id': 'synthetic-account'}),
                                            respuesta({'importados': {}})]
        dispatcher = DespachadorNativo(self.client, Mock())
        with patch('creatorhub.api.archivos.leer_json_usuario', return_value=payload):
            r = dispatcher.despachar('POST', '/api/local/importar', '', {},
                                      codificar({'ruta': 'C:\\selected.json'}), CTX_UI)
        self.assertEqual(r.status, 200)
        self.assertEqual(self.transport.pedir.call_args.args[1], '/api/cloud/import')
        self.assertNotIn('app_secret', self.transport.pedir.call_args.args[2].decode())
        self.assertEqual(self.transport.pedir.call_args.args[4], 'synthetic-account')

    def test_migration_can_be_deferred_without_destroying_backups(self):
        self.client.manual_original = True
        self.assertTrue(self.client.estado()['migration_pending'])
        self.client.migrar(False)
        self.assertFalse(self.client.estado()['migration_pending'])
        self.assertTrue(self.client.estado()['migration_available'])
        self.client._migrar({'tiktok_open_id': 'synthetic-account'})
        self.transport.pedir.assert_not_called()
        self.assertTrue(Path(self.hub.rutas.raiz, 'datos', 'antes_de_nube.sqlite').exists())

    def test_selector_de_google_retorna_solo_al_navegador_que_abrio_cutgc(self):
        inicio = self.iniciar_en_edge()
        self.assertEqual(inicio.hostname, '127.0.0.1')
        self.assertEqual(self.consultar_loopback(inicio.port, inicio.path, {'Host': 'otro.test'})[0], 400)
        status, headers = self.consultar_loopback(inicio.port, inicio.path)
        self.assertEqual(status, 302)
        self.assertIn('HttpOnly', headers['Set-Cookie'])
        self.assertIn('SameSite=Lax', headers['Set-Cookie'])
        self.assertNotIn('Domain=', headers['Set-Cookie'])
        self.assertEqual(self.consultar_loopback(inicio.port, inicio.path)[0], 404)
        destino = urlsplit(headers['Location'])
        self.assertEqual((destino.scheme, destino.netloc, destino.path, destino.query),
                         ('https', urlsplit(ORIGEN).netloc, '/acceso-windows', ''))
        datos = parse_qs(destino.fragment)
        estado, verifier = datos['state'][0], self.client.pending.verifier
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
        self.assertEqual(datos, {'port': [str(inicio.port)], 'state': [estado], 'challenge': [challenge]})
        cookie = {'Cookie': headers['Set-Cookie'].split(';')[0]}
        codigo = 'x' * 43
        retorno = '/cutgc/google/retorno?state=' + estado + '&code=' + codigo
        self.assertEqual(self.consultar_loopback(inicio.port, retorno)[0], 403)
        self.assertEqual(self.consultar_loopback(inicio.port, retorno.replace(estado, 'x' * 43), cookie)[0], 403)
        self.assertEqual(self.consultar_loopback(inicio.port, retorno + '&code=otro', cookie)[0], 400)
        self.assertEqual(self.consultar_loopback(inicio.port, retorno, cookie)[0], 200)
        self.assertEqual(self.consultar_loopback(inicio.port, retorno, cookie)[0], 403)
        self.transport.pedir.assert_not_called()
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'estado': 'autorizado', 'device_id': 'w' * 24,
                                                       'token': 'corte_native_v1_' + 'b' * 43,
                                                       'expires_at': int(time.time()) + 3600,
                                                       'owner': {'uid': 'synthetic-owner', 'email': 'owner@example.test'}})
        self.client._consultar_autorizacion()
        self.assertEqual(self.transport.pedir.call_args.args[1], '/api/native/auth/windows/exchange')
        self.assertEqual(json.loads(self.transport.pedir.call_args.args[2]),
                         {'code': codigo, 'code_verifier': verifier, 'state': estado})
        self.assertTrue(self.client.estado()['authenticated'])
        self.assertFalse(self.client.estado()['connecting'])
        self.assertEqual(self.client.token(), 'corte_native_v1_' + 'b' * 43)
        for privado in ('corte_native_v1_', verifier, estado, codigo, 'user_code', 'verification_uri'):
            self.assertNotIn(privado, json.dumps(self.client.estado()))

    def test_conectar_con_sesion_activa_no_cambia_su_dispositivo(self):
        secreto = self.client.token()
        self.client.abrir = self.hub.abrir_url
        self.assertFalse(self.client.conectar()['connecting'])
        self.assertEqual(self.client.token(), secreto)
        self.hub.abrir_url.assert_not_called()

    def test_cancelacion_reintento_y_grant_de_otra_cuenta_conservan_la_copia(self):
        self.client.cache.meta('owner_uid', 'cuenta-original')
        self.iniciar_en_edge()
        anterior = self.client.pending
        self.client.conectar()
        self.assertIs(self.client.pending, anterior)
        self.assertEqual(self.client.abrir.call_count, 1)
        self.client.conectar(reabrir=True)
        self.assertIsNot(anterior, self.client.pending)
        self.assertTrue(anterior._fin.is_set())
        self.client.pending.resultado = 'cancelled'
        self.client._consultar_autorizacion()
        self.assertFalse(self.client.estado()['connecting'])
        self.transport.pedir.assert_not_called()
        self.client.conectar()
        self.client.pending.resultado = 'e' * 43
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'estado': 'autorizado', 'device_id': 'w' * 24,
                                                       'token': 'corte_native_v1_' + 'b' * 43,
                                                       'expires_at': int(time.time()) + 3600,
                                                       'owner': {'uid': 'otra-cuenta'}})
        self.client._consultar_autorizacion()
        self.assertFalse(self.client.estado()['authenticated'])
        self.assertEqual(self.client.cache.meta('owner_uid'), 'cuenta-original')
        self.assertIn('otra cuenta', self.client.estado()['error'])

    def test_redirect_and_arbitrary_upstream_paths_are_rejected_before_network(self):
        http = HttpsCorte()
        for path in ['https://evil.example/api/session', '//evil.example/api/session', '/api/../secret', '/api/x\\y',
                     '/api/native/%73ession', '/api/native%2fsession', '/api/native/%2573ession',
                     '/api/x//session', '/api/x/./session', '/api/x/%2e%2e/session']:
            with self.assertRaises(ValueError):
                http.pedir('GET', path)

    def test_native_private_routes_and_encoded_variants_never_reach_google_or_cache(self):
        dispatcher = DespachadorNativo(self.client, Mock())
        for path in ['/api/native/%73ession', '/api/native//session', '/api/native/./session',
                     '/api/native/session/', '/api/native/auth/start', '/api/native/devices/self/revoke']:
            with self.subTest(path=path):
                self.client.cache.guardar(path, respuesta({'tiktok_open_id': 'must-stay-private'}))
                r = dispatcher.despachar('GET', path, '', {}, b'', CTX_UI)
                self.assertIn(r.status, (404, 422))
                self.assertNotIn('must-stay-private', r.cuerpo.decode())
        public = dispatcher.despachar('GET', '/api/native/session', '', {}, b'', CTX_UI)
        self.assertEqual(public.status, 200)
        self.assertNotIn('tiktok_open_id', json.loads(public.cuerpo))
        self.transport.pedir.assert_not_called()

    def test_estudio_ia_consulta_el_espacio_actual_y_no_reutiliza_un_borrador_sin_red(self):
        ruta = '/api/ia/planes'
        scope = 'f' * 64
        despachador = DespachadorNativo(self.client, Mock())
        for metodo, recurso in [('GET', ruta), ('POST', ruta), ('GET', ruta + '/id/resultados')]:
            self.assertEqual(despachador.despachar(metodo, recurso, '', {}, b'', CTX_UI).status, 409)
        self.transport.pedir.assert_not_called()
        self.client.cache.guardar(ruta, respuesta({'planes': ['borrador anterior']}))
        self.transport.pedir.side_effect = SinRed
        self.assertEqual(despachador.despachar('GET', ruta, '', {'X-Corte-Cache-Scope': scope}, b'', CTX_UI).status, 503)
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'planes': []})
        respuesta_ia = despachador.despachar('GET', ruta, '', {'X-Corte-Cache-Scope': scope}, b'', CTX_UI)
        self.assertEqual(json.loads(respuesta_ia.cuerpo), {'planes': []})
        self.assertEqual(self.transport.pedir.call_args.kwargs['scope'], scope)

    def test_imagenes_de_comunidad_pasan_el_ticket_sin_abrir_los_hilos_sin_alcance(self):
        despachador = DespachadorNativo(self.client, Mock())
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'ok': True})
        for ruta in ['/api/comunidad/videos/.opaque.signed/portada', '/api/comunidad/imagenes/.opaque.signed']:
            self.assertEqual(despachador.despachar('GET', ruta, '', {}, b'', CTX_UI).status, 200)
            self.assertIn(ruta, self.transport.pedir.call_args.args)
        self.transport.pedir.reset_mock()
        self.assertEqual(despachador.despachar('GET', '/api/comunidad/comentarios/hilos',
                                               '', {}, b'', CTX_UI).status, 409)
        self.transport.pedir.assert_not_called()

    def test_videos_creadores_y_portada_solo_en_linea_y_en_su_espacio(self):
        despacho = DespachadorNativo(self.client, Mock())
        scope = 'f' * 64
        copia = self.client._copia_del_espacio(scope)
        self.client.copia = copia
        ruta = '/api/productos/501/videos-creadores'
        cabeceras = {'X-Corte-Cache-Scope': scope}
        for recurso in (ruta, ruta + '/302/portada'):
            url = recurso + '?pagina=2'
            copia.guardar(url, respuesta({'dato': 'obsoleto'}))
            for metodo, query, headers, status in [
                    ('GET', 'pagina=2', {}, 409), ('GET', 'pagina=2', {'X-Corte-Cache-Scope': 'b'*64}, 409),
                    ('POST', 'pagina=2', cabeceras, 405), ('GET', 'pagina=2&destino=otro', cabeceras, 422)]:
                self.assertEqual(despacho.despachar(metodo, recurso, query, headers, b'', CTX_UI).status, status)
            self.transport.pedir.assert_not_called()
            self.transport.pedir.side_effect = SinRed
            self.assertEqual(despacho.despachar('GET', recurso, 'pagina=2', cabeceras, b'', CTX_UI).status, 503)
            self.transport.pedir.side_effect = None
            original = respuesta({'dato': 'vigente'})
            self.transport.pedir.return_value = original
            self.assertIs(despacho.despachar('GET', recurso, 'pagina=2', cabeceras, b'', CTX_UI), original)
            self.assertEqual(self.transport.pedir.call_args.args[:3], ('GET', url, None))
            self.assertEqual(self.transport.pedir.call_args.kwargs['scope'], scope)
            self.assertEqual(json.loads(copia.leer(url).cuerpo), {'dato': 'obsoleto'})
            self.transport.pedir.reset_mock()

        def cambiar_espacio(*args, **kwargs):
            self.client.copia = self.client._copia_del_espacio('b' * 64)
            return respuesta({'dato': 'otro-espacio'})

        self.transport.pedir.side_effect = cambiar_espacio
        self.assertEqual(despacho.despachar('GET', ruta, 'pagina=2', cabeceras, b'', CTX_UI).status, 409)

    def test_tendencias_siempre_consulta_el_backend_y_preserva_el_filtro(self):
        despachador = DespachadorNativo(self.client, Mock())
        ruta = '/api/tendencias/hashtags'
        query = 'pais=MX&dias=30'
        self.client.cache.guardar(ruta + '?' + query, respuesta({'items': ['anterior']}))
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'items': []})
        resultado = despachador.despachar('GET', ruta, query, {}, b'', CTX_UI)
        self.assertEqual(json.loads(resultado.cuerpo), {'items': []})
        self.assertIn(ruta + '?' + query, self.transport.pedir.call_args.args)
        self.transport.pedir.side_effect = SinRed
        self.assertEqual(despachador.despachar('GET', ruta, query, {}, b'', CTX_UI).status, 503)

    def test_chat_no_guarda_respuestas_privadas_y_se_lee_con_el_espacio_actual(self):
        despachador = DespachadorNativo(self.client, Mock())
        scope = 'e' * 64
        cabeceras = {'X-Corte-Cache-Scope': scope}
        rutas = ['/api/ia/chats', '/api/ia/chats/628330d5-535d-4d91-9813-cb0edecca270']
        for ruta in rutas:
            self.client.cache.guardar(ruta, respuesta({'contenido': 'otra cuenta'}))
            self.assertEqual(despachador.despachar('GET', ruta, '', {}, b'', CTX_UI).status, 409)
            self.transport.pedir.side_effect = SinRed
            self.assertEqual(despachador.despachar('GET', ruta, '', cabeceras, b'', CTX_UI).status, 503)
            self.transport.pedir.side_effect = None
            self.transport.pedir.return_value = respuesta({'contenido': 'mi chat'})
            resultado = despachador.despachar('GET', ruta, '', cabeceras, b'', CTX_UI)
            self.assertEqual(json.loads(resultado.cuerpo)['contenido'], 'mi chat')
            self.assertEqual(self.transport.pedir.call_args.kwargs['scope'], scope)
            self.assertEqual(json.loads(self.client.cache.leer(ruta).cuerpo)['contenido'], 'otra cuenta')

        pagina = 'antes=89afe93f-2e30-4eca-8932-4dabbd7f1d76'
        despachador.despachar('GET', rutas[0], pagina, cabeceras, b'', CTX_UI)
        self.assertEqual(self.transport.pedir.call_args.args[1], rutas[0] + '?' + pagina)
        enviado = b'{"texto":"Idea para la prenda"}'
        self.assertEqual(despachador.despachar('POST', rutas[1], '', {}, enviado, CTX_UI).status, 409)
        self.assertEqual(despachador.despachar('POST', rutas[1], '', cabeceras, enviado, CTX_UI).status, 200)
        self.assertEqual(self.transport.pedir.call_args.kwargs['scope'], scope)
        self.assertEqual(json.loads(self.transport.pedir.call_args.args[2]), json.loads(enviado))

    def test_solo_la_generacion_de_ia_usa_la_espera_extendida(self):
        http = HttpsCorte()
        remote = Mock(code=200, headers={})
        remote.read.return_value = b'{}'
        remote.__enter__, remote.__exit__ = Mock(return_value=remote), Mock(return_value=False)
        http.opener = Mock()
        http.opener.open.return_value = remote
        for metodo, recurso, espera in [
                ('GET', 'planes', 12), ('POST', 'planes', 45), ('POST', 'planes/id', 12),
                ('GET', 'chats/id', 12), ('POST', 'chats/id', 45)]:
            http.pedir(metodo, '/api/ia/' + recurso)
            self.assertEqual(http.opener.open.call_args.kwargs['timeout'], espera)

    def test_encoded_business_query_is_preserved_without_path_decoding(self):
        http = HttpsCorte()
        remote = Mock()
        remote.code, remote.headers = 200, {}
        remote.read.return_value = b'{}'
        remote.__enter__ = Mock(return_value=remote)
        remote.__exit__ = Mock(return_value=False)
        http.opener = Mock()
        http.opener.open.return_value = remote
        result = http.pedir('GET', '/api/muestras?q=texto%20con%2Fseparador')
        self.assertEqual(result.status, 200)
        self.assertTrue(http.opener.open.call_args.args[0].full_url.endswith('?q=texto%20con%2Fseparador'))

    def test_media_proxy_keeps_bytes_mime_and_private_http_policy(self):
        http = HttpsCorte()
        remote = Mock()
        remote.code = 200
        remote.headers = {'Content-Type': 'image/webp', 'ETag': '"aaaaaaaa-sm"',
                          'Cache-Control': 'private, no-store'}
        remote.read.return_value = b'RIFF-synthetic-cover-bytes'
        remote.__enter__, remote.__exit__ = Mock(return_value=remote), Mock(return_value=False)
        http.opener = Mock()
        http.opener.open.return_value = remote
        r = http.pedir('GET', '/img/v/7123456789012345678?v=aaaaaaaa&t=sm')
        headers = {k.lower(): v for k, v in r.cabeceras}
        self.assertEqual(r.cuerpo, remote.read.return_value)
        self.assertEqual(headers['content-type'], 'image/webp')
        self.assertEqual(headers['cache-control'], 'private, no-store')

    def test_offline_images_require_matching_version_variant_and_repair_legacy_mismatch(self):
        from creatorhub.interfaces import RespuestaHttp
        url = '/img/v/7123456789012345678?v=aaaaaaaa&t=sm'
        valid = RespuestaHttp(200, [('Content-Type', 'image/webp'), ('ETag', '"aaaaaaaa-sm"'),
                                   ('Cache-Control', 'private, no-store')], b'correct-cover')
        self.client.cache.guardar(url, valid)
        self.assertEqual(self.client.cache.leer(url).cuerpo, b'correct-cover')
        invalid = RespuestaHttp(200, [('Content-Type', 'image/webp'), ('ETag', '"bbbbbbbb-sm"')], b'new-version')
        for candidate in ['/img/v/7123456789012345678?v=0&t=sm',
                          '/img/v/7123456789012345678?v=bbbbbbbb&t=md',
                          '/img/v/7123456789012345678?v=bbbbbbbb&v=aaaaaaaa&t=sm']:
            self.client.cache.guardar(candidate, invalid)
            self.assertIsNone(self.client.cache.leer(candidate))
        self.client.cache.guardar(url, invalid)
        self.assertEqual(self.client.cache.leer(url).cuerpo, b'correct-cover')
        # Existing installs may already have stored a mismatched response under this URL.
        with self.client.cache.db() as db:
            db.execute('UPDATE cache SET headers=?,body=? WHERE k=?',
                       (json.dumps(invalid.cabeceras), invalid.cuerpo, url))
        self.assertIsNone(self.client.cache.leer(url))
        self.client.cache.guardar('/img/p/8234567890123456789?v=aaaaaaaa&t=sm', valid)
        self.assertIsNotNone(self.client.cache.leer('/img/p/8234567890123456789?v=aaaaaaaa&t=sm'))

    def test_small_offline_cover_is_a_private_fallback_for_same_id_version_and_never_auth_failure(self):
        from creatorhub.interfaces import RespuestaHttp
        self.verificar_espacio('a' * 64)
        self.client.connected = False
        self.transport.pedir.reset_mock()
        route = '/img/v/7123456789012345678'
        sm = route + '?v=aaaaaaaa&t=sm'
        self.client.copia.guardar(sm, RespuestaHttp(200, [('Content-Type', 'image/webp'),
                                                        ('ETag', '"aaaaaaaa-sm"')], b'small-cover'))
        dispatcher = DespachadorNativo(self.client, Mock())
        r = dispatcher.despachar('GET', route, 'v=aaaaaaaa&t=md', {}, b'', CTX_UI)
        self.assertEqual((r.status, r.cuerpo), (200, b'small-cover'))
        self.assertIn(('Cache-Control', 'private, no-store'), r.cabeceras)
        self.assertIsNone(self.client.copia.leer(route + '?v=aaaaaaaa&t=md'))
        for path, query in [(route, 'v=bbbbbbbb&t=md'), (route, 'v=0&t=md'),
                            ('/img/v/7999999999999999999', 'v=aaaaaaaa&t=md'),
                            ('/img/p/7123456789012345678', 'v=aaaaaaaa&t=md')]:
            self.assertEqual(dispatcher.despachar('GET', path, query, {}, b'', CTX_UI).status, 503)
        self.transport.pedir.assert_not_called()
        self.transport.pedir.side_effect = None
        for status in (404, 429, 503):
            self.client.connected = True
            self.transport.pedir.return_value = respuesta({'error': {'codigo': 'no_disponible'}}, status)
            self.assertEqual(dispatcher.despachar('GET', route, 'v=aaaaaaaa&t=md', {}, b'', CTX_UI).cuerpo,
                             b'small-cover')
        self.client.connected = True
        self.transport.pedir.return_value = respuesta({'error': {'codigo': 'sesion_nativa_invalida'}}, 401)
        self.assertEqual(dispatcher.despachar('GET', route, 'v=aaaaaaaa&t=md', {}, b'', CTX_UI).status, 401)
        self.assertFalse(self.client.token())

    @unittest.skipUnless(sys.platform == 'win32', 'Windows shell')
    def test_access_gate_closes_cleanly_and_authenticated_shell_keeps_close_dialog(self):
        from creatorhub.plataforma.windows.ventana import ShellVentana
        for estado in ({'authenticated': False}, {'authenticated': True, 'migration_pending': True},
                       {'authenticated': True, 'migration_pending': False}):
            with self.subTest(estado=estado):
                shell = ShellVentana.__new__(ShellVentana)
                shell.hub = types.SimpleNamespace(cliente_nativo=Mock(), ajustes_pc=lambda: {'segundo_plano': None})
                shell.hub.cliente_nativo.estado.return_value = estado
                shell._saliendo, shell._pregunta_at = False, None
                shell._monotonico = lambda: 1
                shell._despedirse, shell._publicar, shell.mostrar = Mock(), Mock(), Mock()
                with patch('creatorhub.plataforma.windows.ventana.threading.Thread'):
                    cerrado = shell.al_cerrar()
                if not estado['authenticated'] or estado.get('migration_pending'):
                    self.assertTrue(cerrado)
                    shell._despedirse.assert_called_once()
                    shell._publicar.assert_not_called()
                else:
                    self.assertFalse(cerrado)
                    shell._despedirse.assert_not_called()
                    shell._publicar.assert_called_once_with({'tipo': 'ventana.preguntar_cierre'})

    def test_sqlite_cache_survives_reopening_and_offline_reads_are_immediate(self):
        self.verificar_espacio('a' * 64)
        self.client.connected = False
        self.client.copia.guardar('/api/snapshot', respuesta(self.snapshot()))
        restored = CacheNativa(self.client.copia.ruta)
        self.assertIsNotNone(restored.leer('/api/snapshot'))
        dispatcher = DespachadorNativo(self.client, Mock())
        result = dispatcher.despachar('GET', '/api/snapshot', '', {}, b'', CTX_UI)
        self.assertEqual(result.status, 200)
        self.assertIn(('X-CH-Fuente', 'copia'), result.cabeceras)
        self.assertEqual(self.transport.pedir.call_count, 2)

    def test_historical_database_and_organization_backup_are_preserved(self):
        file = Path(self.hub.rutas.raiz, 'datos', 'antes_de_nube.sqlite')
        self.assertTrue(file.is_file())
        backup = sqlite3.connect(file)
        try:
            self.assertGreater(backup.execute('SELECT COUNT(*) FROM plantillas').fetchone()[0], 0)
        finally:
            backup.close()
        self.assertTrue(Path(self.hub.rutas.raiz, 'datos', 'organizacion_antes_de_nube.json').is_file())
        self.assertNotEqual(self.client.replica.ruta, self.db.ruta)
        self.client.cache.guardar('/api/snapshot', respuesta(self.snapshot()))
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta(self.snapshot())
        self.client._actualizar_copia()
        with self.db.lector() as db:
            self.assertGreater(db.execute('SELECT COUNT(*) FROM plantillas').fetchone()[0], 0)

    def test_durable_outbox_replays_same_operation_id_and_clears_only_confirmation(self):
        scope = 'a' * 64
        self.verificar_espacio(scope)
        revision = self.client.local.exportar()['preferencias']['rev']
        op = {'op_id': secrets.token_hex(16), 'tipo': 'preferencias.editar',
              'cambios': {'tema': 'oscuro', 'rev': revision}}
        result = self.client.aplicar_ops([op])
        self.assertEqual(result['en_cola'], [op['op_id']])
        self.assertEqual(CacheNativa(self.client.cache.ruta).pendientes(scope=scope), [op])
        self.transport.pedir.side_effect = SinRed()
        with self.assertRaises(SinRed):
            self.client.flush()
        self.assertEqual(len(self.client.cache.pendientes(scope=scope)), 1)
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'resultados': [{'op_id': op['op_id'], 'estado': 'duplicada'}]})
        self.client.flush()
        self.assertEqual(self.client.cache.pendientes(scope=scope), [])
        payload = json.loads(self.transport.pedir.call_args.args[2])
        self.assertEqual(payload['ops'][0]['op_id'], op['op_id'])
        self.assertEqual(self.transport.pedir.call_args.kwargs['scope'], scope)

    def test_rejected_optimistic_change_refreshes_even_with_unchanged_server_revision_and_preserves_other_pending(self):
        scope = 'a' * 64
        self.verificar_espacio(scope)
        c = self.client
        server_snapshot = self.snapshot()
        historical = Path(self.db.ruta).read_bytes()
        c.cache.guardar('/api/snapshot', respuesta(server_snapshot))
        c.cache.meta('snapshot_revision', 'unchanged-server-revision')
        rejected = {'op_id': secrets.token_hex(16), 'tipo': 'preferencias.editar',
                    'cambios': {'tema': 'oscuro', 'rev': server_snapshot['local']['preferencias']['rev']}}
        note_id = secrets.token_hex(16)
        pending = {'op_id': secrets.token_hex(16), 'tipo': 'nota.crear',
                   'datos': {'id': note_id, 'entidad': 'general', 'entidad_id': None, 'texto': 'Nota pendiente de prueba'}}
        c.aplicar_ops([rejected, pending])
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({'resultados': [
            {'op_id': rejected['op_id'], 'estado': 'conflicto', 'objeto': server_snapshot['local']['preferencias']}]})
        c.flush()
        self.assertEqual(c.cache.meta('snapshot_revision'), '')
        self.assertEqual(c.cache.pendientes(scope=scope), [pending])
        self.transport.pedir.return_value = respuesta(server_snapshot)
        self.assertTrue(c._actualizar_copia())
        self.assertEqual(c.local.exportar()['preferencias']['tema'], server_snapshot['local']['preferencias']['tema'])
        self.assertEqual(c.local.exportar()['notas'][0]['id'], note_id)
        self.assertEqual(c.cache.pendientes(scope=scope), [pending])
        self.assertEqual(Path(self.db.ruta).read_bytes(), historical)

    def test_acuse_ajeno_malformado_y_repetido_no_descarta_otras_operaciones(self):
        scope = 'a' * 64
        self.verificar_espacio(scope)
        a = {'op_id': 'a', 'tipo': 'nota.editar'}
        b = {'op_id': 'b', 'tipo': 'nota.editar'}
        self.client.cache.encolar([a], scope)
        def recibir(*args, **kwargs):
            self.assertEqual(json.loads(args[2])['ops'], [a])
            self.client.cache.encolar([b], scope)
            return respuesta({'resultados': [{'op_id': 'b', 'estado': 'duplicada'}]})
        self.transport.pedir.side_effect = recibir
        self.client.flush()
        self.transport.pedir.side_effect = None
        correcto = {'op_id': 'a', 'estado': 'aplicada'}
        for cuerpo in ({}, {'resultados': [correcto, correcto]}, {'resultados': [correcto, {'op_id': 'b'}]}):
            self.transport.pedir.return_value = respuesta(cuerpo)
            self.client.flush()
            self.assertEqual(CacheNativa(self.client.cache.ruta).pendientes(scope=scope), [a, b])
        self.transport.pedir.return_value = respuesta({'resultados': [correcto]})
        self.client.flush()
        self.assertEqual(self.client.cache.pendientes(scope=scope), [b])

    def test_mismo_id_en_dos_espacios_y_recuperacion_selectiva_de_filas_anteriores(self):
        a, b = 'a' * 64, 'b' * 64
        c = self.client
        dp = DespachadorNativo(c, Mock())
        def recuperar(**campos):
            return dp.despachar('POST', '/api/native/migrate', '', {}, codificar({'review_pending': True, **campos}), CTX_UI)
        c.cache.meta('owner_uid', 'owner')
        op_a = {'op_id': 'igual', 'tipo': 'nota.editar', 'cambios': {'texto': 'Para A'}}
        op_b = {**op_a, 'cambios': {'texto': 'Para B'}}
        legado = {'op_id': 'antigua', 'tipo': 'nota.editar'}
        otra = {'op_id': 'otra', 'tipo': 'nota.editar'}
        c.cache.encolar([legado, otra])
        c.cache.encolar([op_a], a)
        c.cache.encolar([op_b], b)
        c.cache.fijar_titular_del_legado()
        identidad_b = self.verificar_espacio(b)
        self.transport.pedir.return_value = respuesta(identidad_b)
        self.assertEqual(recuperar().status, 200)
        self.assertEqual(recuperar(confirm=True, scope=a, pending_ids=['antigua']).status, 409)
        self.assertEqual(c.cache.pendientes(), [legado, otra])
        self.assertEqual(recuperar(confirm=True, scope=b, pending_ids=['antigua']).status, 200)
        self.assertEqual(recuperar(confirm=True, scope=b, pending_ids=['antigua']).status, 200)
        conectado = CacheNativa(c.cache.ruta)
        self.assertEqual(conectado.pendientes(), [otra])
        self.assertEqual(conectado.pendientes(scope=a), [op_a])
        self.assertEqual(conectado.pendientes(scope=b), [op_b, legado])
        self.transport.pedir.return_value = respuesta({'resultados': [{'op_id': 'igual', 'estado': 'duplicada'}]})
        c.flush()
        self.assertEqual(self.transport.pedir.call_args.kwargs['scope'], b)
        self.assertEqual(conectado.pendientes(scope=a), [op_a])
        self.assertEqual(conectado.pendientes(scope=b), [legado])
        self.assertEqual(json.loads(dp.despachar('GET', '/api/native/ops', '', {}, b'', CTX_UI).cuerpo), {'ops': [legado]})
        intento_anterior = dp.despachar('POST', '/api/native/ops', '', {'X-Corte-Cache-Scope': a}, codificar({'ops': [op_a]}), CTX_UI)
        self.assertEqual(intento_anterior.status, 409)

    def test_reabrir_replica_con_mas_de_un_lote_conserva_todas_las_notas(self):
        scope = 'a' * 64
        self.verificar_espacio(scope)
        copia = self.snapshot()
        ops = [{'op_id': f'nota-{i}', 'tipo': 'nota.crear', 'datos': {'id': str(i).zfill(32),
                'entidad': 'general', 'entidad_id': None, 'texto': f'Nota {i}'}} for i in range(201)]
        self.client.cache.encolar(ops[:150], scope)
        self.client.cache.encolar(ops[150:], scope)
        self.transport.pedir.return_value = respuesta(copia)
        self.assertTrue(self.client._actualizar_copia())
        self.assertEqual(len(self.client.local.exportar()['notas']), 201)
        self.assertEqual(self.client.cache.pendientes(scope=scope), ops)
        with patch.object(self.client.local, 'importar', side_effect=ValueError('fallo simulado')):
            with self.assertRaises(ValueError):
                self.client._actualizar_copia()
        self.assertIsNone(self.client.replica_copia)
        self.assertTrue(self.client._actualizar_copia())
        self.assertEqual(len(self.client.local.exportar()['notas']), 201)

    def test_dos_recuperaciones_simultaneas_solo_vinculan_una_cuenta(self):
        import concurrent.futures
        import threading
        from creatorhub.errores import ErrorDominio
        cache = self.client.cache
        op = {'op_id': 'anterior', 'tipo': 'nota.editar'}
        cache.encolar([op])
        salida = threading.Barrier(2)
        def reclamar(scope):
            salida.wait(timeout=5)
            try:
                cache.reclamar(['anterior'], scope)
                return scope
            except ErrorDominio as error:
                self.assertEqual(error.http, 409)
                return None
        a, b = 'a' * 64, 'b' * 64
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            dueños = [s for s in pool.map(reclamar, (a, b)) if s]
        self.assertEqual(len(dueños), 1)
        vencedor = dueños[0]
        self.assertEqual(cache.pendientes(scope=vencedor), [op])
        self.assertEqual(cache.pendientes(scope=b if vencedor == a else a), [])
        cache.confirmar([{'op_id': 'anterior', 'estado': 'aplicada'}], scope=vencedor)
        cache.reclamar(['anterior'], vencedor)  # reintento posterior al acuse del servidor
        self.assertEqual(cache.pendientes(scope=vencedor), [])
        with cache.db() as db:
            conservado = db.execute("SELECT op FROM cola_recuperada WHERE id='anterior' AND scope=?", (vencedor,)).fetchone()
        self.assertEqual(json.loads(conservado[0]), op)

    def test_credencial_reciente_no_adopta_legado_sin_titular_ni_lee_replicas_anteriores(self):
        c = self.client
        c.cache.encolar([{'op_id': 'sin-dueno', 'tipo': 'nota.crear'}])
        c.cache.fijar_titular_del_legado()
        c.cache.meta('owner_uid', 'owner')  # login posterior en el mismo PC
        c.cache.fijar_titular_del_legado()
        self.assertEqual(c.cache.meta('cola_anterior_titular'), '')
        local = Mock()
        dp = DespachadorNativo(c, local)
        c.cache.guardar('/api/muestras', respuesta({'antigua': True}))
        self.transport.pedir.side_effect = SinRed()
        for ruta in ('/api/notas', '/api/muestras'):
            self.assertEqual(dp.despachar('GET', ruta, '', {}, b'', CTX_UI).status, 503)
        local.despachar.assert_not_called()
        identidad = self.verificar_espacio('a' * 64)
        self.transport.pedir.return_value = respuesta(identidad)
        self.assertEqual(c.recuperar_pendientes({'review_pending': True}).status, 409)
        self.assertNotIn('legacy_pending_count', c.estado())
        self.assertEqual(len(c.cache.pendientes()), 1)

    def test_logout_preserves_copy_and_pending_work(self):
        self.client.cache.guardar('/api/snapshot', respuesta(self.snapshot()))
        self.client.cache.encolar([{'op_id': 'pending-id', 'tipo': 'nota.crear'}])
        self.transport.pedir.side_effect = SinRed()
        state = self.client.salir()
        self.assertFalse(state['authenticated'])
        self.assertTrue(state['hay_copia'])
        self.assertEqual(len(self.client.cache.pendientes()), 1)

    def test_migration_requires_exact_tiktok_identity_and_confirmed_200(self):
        self.client.manual_original = True
        self.client._migrar({'tiktok_open_id': 'another-account'})
        self.transport.pedir.assert_not_called()
        self.assertIsNone(self.client.cache.meta('organizacion_migrada'))
        self.transport.pedir.side_effect = None
        self.transport.pedir.return_value = respuesta({}, 503)
        self.client._migrar({'tiktok_open_id': 'synthetic-account'})
        self.assertIsNone(self.client.cache.meta('organizacion_migrada'))
        self.transport.pedir.return_value = respuesta({'importados': {}})
        self.client._migrar({'tiktok_open_id': 'synthetic-account'})
        self.assertEqual(self.client.cache.meta('organizacion_migrada'), '1')
        self.assertNotIn('app_secret', self.transport.pedir.call_args.args[2].decode())


if __name__ == '__main__':
    unittest.main()
