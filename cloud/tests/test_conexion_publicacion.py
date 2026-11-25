"""Conexión Shop secundaria por HTTP, con dos aplicaciones y un proveedor sintético."""
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from cloud.app import Settings, create_app
from creatorhub.hub import iniciar_hub
from creatorhub.interfaces import OpcionesHub
from creatorhub.tiktok.cliente import P_PERFIL, P_TOKEN
from creatorhub.tiktok.publicaciones import POST_VIDEO, SCOPE


ORIGEN = 'https://corte.example'
ESTUDIO = 'https://estudio.corte.example'
SHOP = '/api/publicaciones/shop'
CONEXION = SHOP + '/conexion'
CALLBACK = '/oauth/shop/publicacion'
CREDENCIALES = {'app_key': 'synthetic-publisher', 'app_secret': 'SyntheticPublishingSecret012345'}
CODIGO = 'synthetic-one-time-authorization-code'
USUARIO = 'creadora_prueba'


class ConexionPublicacionHTTPTests(unittest.TestCase):
    def setUp(self):
        carpeta = tempfile.TemporaryDirectory()
        self.addCleanup(carpeta.cleanup)
        self.raiz = Path(carpeta.name)
        self.enterContext(patch.dict(os.environ, {'CORTE_PUBLIC_URL': ORIGEN,
                                                  'CORTE_ENCRYPTION_KEY': 'synthetic-encryption-key-' * 3}))
        self.transporte = Mock()
        self.enterContext(patch('creatorhub.hub.crear_transporte_real', return_value=self.transporte))
        self.hub = iniciar_hub(OpcionesHub(modo='real', nube=True, sin_lan=True, raiz_datos=carpeta.name,
                                           sync_al_iniciar=False))
        self.addCleanup(self.hub.detener, 10)
        futuro = int(time.time()) + 86400
        self.pedidos = {'app_key': 'synthetic-orders', 'app_secret': 'SyntheticOrdersSecret0123456',
                        'open_id': 'synthetic-orders-open-id', 'access_token': 'synthetic-orders-access',
                        'refresh_token': 'synthetic-orders-refresh', 'access_expira_at': futuro,
                        'refresh_expira_at': futuro + 86400, 'user_type': 1,
                        'granted_scopes': ['creator.affiliate.info']}
        self.publicacion = {'open_id': 'synthetic-publisher-open-id', 'user_type': 1,
                            'access_token': 'synthetic-publishing-access', 'refresh_token': 'synthetic-publishing-refresh',
                            'access_token_expire_in': futuro, 'refresh_token_expire_in': futuro + 86400,
                            'granted_scopes': ['creator.affiliate.info', SCOPE]}
        self.username_publicacion = USUARIO
        self.transporte.manejar.side_effect = self.proveedor
        self.hub.boveda.mutar(lambda d: d.update(self.pedidos), cambia_credenciales=True)
        self.hub.auth._espejar()
        self.hub.auth._guardar_perfil({'creator_open_id': self.pedidos['open_id'], 'username': USUARIO})
        self.principal = self.hub.boveda.leer()
        with self.hub.almacen.escritor() as db:
            db.execute("INSERT INTO ordenes(order_id,creada_at,estado,huella,actualizado_at) VALUES('o1',1,'SETTLED','h1',2)")
            db.execute("INSERT INTO productos(product_id,titulo,actualizado_at) VALUES('123','Abrigo',3)")
        claims = {'uid': 'synthetic-owner', 'email': 'owner@example.test'}
        firebase = self.firebase = Mock()
        firebase.web_config = {'authDomain': 'corte-test.firebaseapp.com'}
        firebase.verify_session.side_effect = lambda cookie: claims if cookie == 'owner-session' else None
        settings = Settings(ORIGEN, 'synthetic-session-key-' * 3, '', carpeta.name, carpeta.name,
                            auth_provider='firebase', web_origins=frozenset({ESTUDIO}))
        app = create_app(settings, self.hub, firebase)
        app.testing = True
        self.owner = app.test_client()
        self.owner.set_cookie('__session', 'owner-session', domain='corte.example', secure=True)
        self.visita = app.test_client()
        self.cabeceras = {'Origin': ORIGEN, 'X-CH-Hub': '1',
                          'X-Corte-Cache-Scope': self.owner.get('/api/cloud/session', base_url=ORIGEN).json['cache_scope']}

    def proveedor(self, metodo, url, cabeceras, cuerpo):
        destino = urlsplit(url)
        q = parse_qs(destino.query)
        if destino.path == P_TOKEN:
            self.assertEqual((metodo, q['app_key'], q['app_secret'], q['auth_code']),
                             ('GET', [CREDENCIALES['app_key']], [CREDENCIALES['app_secret']], [CODIGO]))
            return 200, {'code': 0, 'data': dict(self.publicacion)}
        if destino.path == P_PERFIL:
            if q['app_key'] == [self.pedidos['app_key']]:
                grant, username = self.pedidos, USUARIO
            else:
                self.assertEqual(q['app_key'], [CREDENCIALES['app_key']])
                grant, username = self.publicacion, self.username_publicacion
            self.assertEqual(cabeceras['x-tts-access-token'], grant['access_token'])
            return 200, {'code': 0, 'data': {'username': username, 'creator_open_id': grant['open_id']}}
        if destino.path == POST_VIDEO:
            self.assertEqual((metodo, q['app_key'], cabeceras['x-tts-access-token']),
                             ('POST', [CREDENCIALES['app_key']], self.publicacion['access_token']))
            return 200, {'code': 0, 'data': {'video': {'id': '789'}}}
        self.fail('Llamada inesperada al proveedor: ' + destino.path)

    def peticion(self, accion='', datos=None, *, cliente=None, cabeceras=None, ruta=CONEXION):
        return (cliente or self.owner).open(ruta + accion, method='GET' if datos is None else 'POST',
                                             json=datos, headers=self.cabeceras if cabeceras is None else cabeceras,
                                             base_url=ORIGEN)

    def ok(self, respuesta):
        self.assertEqual(respuesta.status_code, 200, respuesta.text)
        self.sin_secretos(respuesta.text)
        return respuesta.json

    def sin_secretos(self, texto):
        for secreto in [CREDENCIALES['app_secret'], CODIGO, self.pedidos['app_secret'],
                        self.pedidos['access_token'], self.pedidos['refresh_token'],
                        self.publicacion['access_token'], self.publicacion['refresh_token']]:
            self.assertNotIn(secreto, texto)

    def iniciar(self):
        enlace = self.ok(self.peticion('/autorizar', {}))
        self.assertGreater(enlace['expira_at'], int(time.time()))
        url = urlsplit(enlace['url'])
        self.assertEqual(url.scheme, 'https')
        q = parse_qs(url.query)
        self.assertEqual(q['app_key'], [CREDENCIALES['app_key']])
        return q['state'][0]

    def retorno(self, state, cliente=None, ruta=CALLBACK, codigo=CODIGO):
        return (cliente or self.owner).get(ruta, query_string={'code': codigo, 'state': state}, base_url=ORIGEN)

    def pendiente(self):
        state = self.iniciar()
        retorno = self.retorno(state)
        self.assertEqual(retorno.status_code, 303, retorno.text)
        self.sin_secretos(retorno.text + retorno.headers['Location'])
        estado = self.ok(self.peticion())
        self.assertFalse(estado['vinculada'])
        self.assertEqual(estado['pendiente']['usuario_principal'], USUARIO)
        self.assertEqual(estado['pendiente']['usuario_publicacion'], USUARIO)
        return estado['pendiente']['id']

    def conserva_pedidos(self):
        self.assertEqual(self.hub.boveda.leer(), self.principal)
        self.assertEqual(self.hub.auth.cuenta()['username'], USUARIO)
        with self.hub.almacen.lector() as db:
            self.assertEqual([tuple(r) for r in db.execute('SELECT order_id,estado,huella FROM ordenes')],
                             [('o1', 'SETTLED', 'h1')])
            self.assertEqual([tuple(r) for r in db.execute('SELECT product_id,titulo FROM productos')],
                             [('123', 'Abrigo')])

    def test_vincular_publicar_reintentar_y_desconectar_conserva_pedidos(self):
        inicial = self.ok(self.peticion())
        self.assertFalse(inicial['configurada'])
        self.assertFalse(inicial['vinculada'])
        self.assertEqual(inicial['redirect_uri'], ORIGEN + CALLBACK)
        self.assertTrue(self.ok(self.peticion('/configurar', CREDENCIALES))['configurada'])
        candidato = self.pendiente()
        capacidad = lambda: self.ok(self.peticion('/capacidades', ruta=SHOP))['scope_concedido']
        self.assertFalse(capacidad())
        aceptado = self.ok(self.peticion('/confirmar', {'id': candidato, 'confirmar': True}))
        self.assertTrue(aceptado['vinculada'])
        self.assertTrue(aceptado['scope_concedido'])
        self.assertIsNone(aceptado['pendiente'])
        self.assertTrue(capacidad())
        video = {'file_id': 'synthetic-clip', 'titulo': 'Abrigo', 'product_id': '123',
                 'titulo_ancla': 'Abrigo', 'confirmar': True}
        for _ in range(2):
            self.assertEqual(self.ok(self.peticion('/publicar', video, ruta=SHOP))['video_id'], '789')
        self.assertEqual(sum(urlsplit(c.args[1]).path == POST_VIDEO for c in self.transporte.manejar.call_args_list), 1)
        for archivo in self.raiz.rglob('*'):
            if archivo.is_file():
                self.sin_secretos(archivo.read_bytes().decode('latin-1'))
        self.assertFalse(self.ok(self.peticion('/desconectar', {'confirmar': True}))['vinculada'])
        self.assertFalse(capacidad())
        self.conserva_pedidos()

    def test_todas_las_rutas_requieren_propietario_y_cache_scope_principal(self):
        sin_scope = {k: v for k, v in self.cabeceras.items() if k != 'X-Corte-Cache-Scope'}
        for accion, datos in [('', None), ('/configurar', CREDENCIALES), ('/autorizar', {}),
                             ('/confirmar', {'id': 'otro', 'confirmar': True}), ('/desconectar', {'confirmar': True})]:
            with self.subTest(accion=accion):
                anonimo = self.peticion(accion, datos, cliente=self.visita)
                self.assertEqual(anonimo.status_code, 401)
                self.sin_secretos(anonimo.text)
                for headers in (sin_scope, {**sin_scope, 'X-Corte-Cache-Scope': 'a' * 64}):
                    rechazo = self.peticion(accion, datos, cabeceras=headers)
                    self.assertEqual((rechazo.status_code, rechazo.json['error']['codigo']),
                                     (409, 'cuenta_cambio_sin_aplicar'))
        csrf = self.peticion('/configurar', CREDENCIALES, cabeceras={**self.cabeceras, 'Origin': 'https://otra.example'})
        self.assertEqual(csrf.status_code, 403)
        self.assertFalse(self.ok(self.peticion())['configurada'])
        self.transporte.manejar.assert_not_called()

    def test_state_exclusivo_solo_un_canje_y_confirmacion_explicita(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        state = self.iniciar()
        principal = self.hub.auth.link(False)['state']
        for cliente, ruta, dato in [(self.visita, CALLBACK, 'invalido'), (self.owner, '/oauth/shop', state),
                                    (self.owner, CALLBACK, principal), (self.owner, CALLBACK, 'desconocido')]:
            rechazo = self.retorno(dato, cliente, ruta)
            self.assertGreaterEqual(rechazo.status_code, 400)
            self.sin_secretos(rechazo.text)
            self.assertNotIn(dato, rechazo.text)
        self.transporte.manejar.assert_not_called()
        self.assertEqual(self.retorno(state).status_code, 303)
        cantidad = self.transporte.manejar.call_count
        self.assertEqual(self.retorno(state).status_code, 200)
        self.assertGreaterEqual(self.retorno(state, codigo='otro-codigo').status_code, 400)
        self.assertEqual(self.transporte.manejar.call_count, cantidad)
        identificador = self.ok(self.peticion())['pendiente']['id']
        for datos in ({'id': identificador}, {'id': identificador, 'confirmar': 1},
                      {'id': 'otro', 'confirmar': True}):
            self.assertGreaterEqual(self.peticion('/confirmar', datos).status_code, 400)
            self.assertFalse(self.ok(self.peticion())['vinculada'])
        self.assertTrue(self.ok(self.peticion('/confirmar', {'id': identificador, 'confirmar': True}))['vinculada'])
        self.assertEqual(self.peticion('/desconectar', {'confirmar': False}).status_code, 422)
        self.assertTrue(self.ok(self.peticion())['vinculada'])
        self.conserva_pedidos()

    def test_qr_sin_cookie_solo_recibe_el_retorno_y_confirma_el_propietario_que_lo_inicio(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        state = self.iniciar()
        self.assertEqual(self.retorno(state, self.visita, '/oauth/shop').status_code, 401)
        recibido = self.retorno(state, self.visita)
        self.assertEqual(recibido.status_code, 200)
        self.assertIn('Vuelve a CUTGC en tu computadora', recibido.text)
        self.assertNotIn('Set-Cookie', recibido.headers)
        self.assertIn('no-store', recibido.headers['Cache-Control'])
        self.sin_secretos(recibido.text)
        for dato in (state, USUARIO):
            self.assertNotIn(dato, recibido.text)
        llamadas = self.transporte.manejar.call_count
        repetido = self.retorno(state, self.visita)
        self.assertEqual((repetido.status_code, repetido.text), (200, recibido.text))
        self.assertIn('href="/#/ajustes/tiktok"', repetido.text)
        self.assertGreaterEqual(self.retorno(state, self.visita, codigo='otro-codigo').status_code, 400)
        self.assertEqual(self.transporte.manejar.call_count, llamadas)
        self.assertFalse(self.visita.get('/api/cloud/session', base_url=ORIGEN).json['authenticated'])
        self.assertEqual(self.peticion(cliente=self.visita).status_code, 401)
        pendiente = self.ok(self.peticion())
        self.assertFalse(pendiente['vinculada'])
        confirmar = {'id': pendiente['pendiente']['id'], 'confirmar': True}
        self.assertEqual(self.peticion('/confirmar', confirmar, cliente=self.visita).status_code, 401)
        dueño = self.firebase.verify_session.side_effect
        self.firebase.verify_session.side_effect = lambda cookie: ({'uid': 'otro-propietario'} if cookie == 'otro'
                                                                   else dueño(cookie))
        otro = self.owner.application.test_client()
        otro.set_cookie('__session', 'otro', domain='corte.example', secure=True)
        otro_scope = otro.get('/api/cloud/session', base_url=ORIGEN).json['cache_scope']
        self.assertEqual(self.retorno(state, otro).status_code, 409)
        self.assertEqual(self.peticion('/confirmar', confirmar, cliente=otro,
                                       cabeceras={**self.cabeceras, 'X-Corte-Cache-Scope': otro_scope}).status_code, 409)
        self.assertTrue(self.ok(self.peticion('/confirmar', confirmar))['vinculada'])
        confirmado = self.retorno(state, self.visita)
        self.assertEqual(confirmado.status_code, 200)
        self.assertIn('Cuenta confirmada', confirmado.text)
        self.assertNotIn(USUARIO, confirmado.text)
        self.assertEqual(self.transporte.manejar.call_count, llamadas)
        self.conserva_pedidos()

    def test_qr_del_origen_secundario_recibe_en_el_canonico_y_confirma_en_el_secundario(self):
        # El gateway conserva Origin y vuelve a fijar el Host canónico antes de llegar aquí.
        cabeceras = {**self.cabeceras, 'Origin': ESTUDIO}
        self.ok(self.peticion('/configurar', CREDENCIALES, cabeceras=cabeceras))
        enlace = self.ok(self.peticion('/autorizar', {}, cabeceras=cabeceras))
        state = parse_qs(urlsplit(enlace['url']).query)['state'][0]
        recibido = self.retorno(state, self.visita)
        self.assertEqual(recibido.status_code, 200)
        self.assertNotIn('Set-Cookie', recibido.headers)
        estado = self.ok(self.peticion(cabeceras=cabeceras))
        self.assertFalse(estado['vinculada'])
        datos = {'id': estado['pendiente']['id'], 'confirmar': True}
        self.assertEqual(self.peticion('/confirmar', datos, cliente=self.visita, cabeceras=cabeceras).status_code, 401)
        self.assertTrue(self.ok(self.peticion('/confirmar', datos, cabeceras=cabeceras))['vinculada'])
        self.conserva_pedidos()

    def test_qr_vencido_nativo_o_de_otro_creador_no_canjea_el_codigo(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        conexion = self.hub.conexion_publicacion
        nativo = conexion.autorizar(self.cabeceras['X-Corte-Cache-Scope'], desde_web=False)
        self.assertEqual(self.retorno(parse_qs(urlsplit(nativo['url']).query)['state'][0], self.visita).status_code, 401)
        state = self.iniciar()
        with patch.object(conexion.cliente, 'ahora', return_value=int(time.time()) + 3600):
            vencido = self.retorno(state, self.visita)
            self.assertEqual(vencido.status_code, 401)
            self.assertIn('Volver a Ajustes', vencido.text)
            self.assertIn('genera uno nuevo', vencido.text)
        self.hub.boveda.mutar(lambda d: d.update(open_id='otra-creadora'), cambia_credenciales=True)
        self.assertEqual(self.retorno(state, self.visita).status_code, 409)
        self.transporte.manejar.assert_not_called()

    def test_recibo_exacto_no_prolonga_la_vigencia_ni_revive_un_intento_anterior(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        conexion = self.hub.conexion_publicacion
        state = self.iniciar()
        self.assertEqual(self.retorno(state).status_code, 303)
        guardado = conexion.boveda.leer()
        expira = guardado['pendiente']['expira_at']
        self.assertEqual(guardado['recibo']['expira_at'], expira)
        self.assertNotIn(CODIGO, str(guardado))
        self.assertNotIn(state, str(guardado))
        llamadas = self.transporte.manejar.call_count
        with patch.object(conexion.cliente, 'ahora', return_value=expira - 1):
            self.assertEqual(self.retorno(state, self.visita).status_code, 200)
        self.assertEqual(conexion.boveda.leer(), guardado)
        with patch.object(conexion.cliente, 'ahora', return_value=expira):
            self.assertEqual(self.retorno(state, self.visita).status_code, 401)
            vencido = self.retorno(state)
            self.assertEqual(vencido.status_code, 410)
            self.assertIn('Venció el plazo de 10 minutos', vencido.text)
            self.assertIn('Volver a Ajustes', vencido.text)
            conexion.purgar()
            self.assertNotIn('recibo', conexion.boveda.leer())
        self.assertEqual(self.transporte.manejar.call_count, llamadas)
        segundo = self.iniciar()
        self.assertEqual(self.retorno(segundo).status_code, 303)
        self.iniciar()
        self.assertGreaterEqual(self.retorno(segundo, self.visita).status_code, 400)

    def test_open_id_igual_no_identifica_usuario_entre_aplicaciones_y_se_puede_reintentar(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        self.publicacion['open_id'] = self.pedidos['open_id']
        self.username_publicacion = 'otra_creadora'
        rechazo = self.retorno(self.iniciar())
        self.assertGreaterEqual(rechazo.status_code, 400)
        self.sin_secretos(rechazo.text)
        estado = self.ok(self.peticion())
        self.assertFalse(estado['vinculada'])
        self.assertIsNone(estado['pendiente'])
        self.conserva_pedidos()
        self.username_publicacion = USUARIO
        self.publicacion['open_id'] = 'otro-id-para-la-misma-creadora'
        candidato = self.pendiente()
        self.assertTrue(self.ok(self.peticion('/confirmar', {'id': candidato, 'confirmar': True}))['vinculada'])

    def test_no_se_puede_aplicar_una_autorizacion_pendiente_a_otra_cuenta_principal(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        candidato = self.pendiente()
        self.hub.boveda.mutar(lambda d: d.update(open_id='nueva-identidad'), cambia_credenciales=True)
        datos = {'id': candidato, 'confirmar': True}
        self.assertEqual(self.peticion('/confirmar', datos).status_code, 409)
        self.cabeceras['X-Corte-Cache-Scope'] = self.owner.get('/api/cloud/session', base_url=ORIGEN).json['cache_scope']
        self.assertGreaterEqual(self.peticion('/confirmar', datos).status_code, 400)
        self.assertFalse(self.ok(self.peticion())['vinculada'])

    def test_un_canje_en_curso_no_deja_tokens_de_la_app_anterior_despues_de_reconfigurar(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        state = self.iniciar()
        nueva = {'app_key': 'synthetic-next-publisher', 'app_secret': 'SyntheticNextSecret012345678'}

        def cambiar_durante_canje(metodo, url, headers, body):
            resultado = self.proveedor(metodo, url, headers, body)
            if urlsplit(url).path == P_TOKEN:
                self.ok(self.peticion('/configurar', nueva))
            return resultado

        self.transporte.manejar.side_effect = cambiar_durante_canje
        respuesta = self.retorno(state)
        self.assertEqual(respuesta.status_code, 409, respuesta.text)
        estado = self.ok(self.peticion())
        self.assertIsNone(estado['pendiente'])
        self.assertFalse(estado['vinculada'])
        oauth = self.ok(self.peticion('/autorizar', {}))
        self.assertEqual(parse_qs(urlsplit(oauth['url']).query)['app_key'], [nueva['app_key']])
        self.conserva_pedidos()

    def test_grant_sin_permiso_o_sin_creador_no_se_puede_confirmar(self):
        self.ok(self.peticion('/configurar', CREDENCIALES))
        valido = dict(self.publicacion)
        for cambio in ({'granted_scopes': ['creator.affiliate.info']}, {'user_type': 2},
                       {'access_token_expire_in': 0}):
            with self.subTest(cambio=cambio):
                self.publicacion = {**valido, **cambio}
                respuesta = self.retorno(self.iniciar())
                self.assertGreaterEqual(respuesta.status_code, 400)
                self.sin_secretos(respuesta.text)
                estado = self.ok(self.peticion())
                self.assertIsNone(estado['pendiente'])
                self.assertFalse(estado['vinculada'])
        self.conserva_pedidos()
