"""Consentimiento opcional de gestión. El proveedor, la identidad y los datos son sintéticos."""
from urllib.parse import parse_qs, urlsplit
from unittest import TestCase, mock

from cloud import app as nube
from cloud.tests import test_display_import as fixture
from creatorhub.tiktok_dev.cliente import P_REVOCAR, P_TOKEN, P_USUARIO, SCOPES, SCOPE_GESTION


class GestionDisplayTests(TestCase):
    @classmethod
    def setUpClass(cls):
        fixture.DisplayImportTests.setUpClass()

    def setUp(self):
        self.base = fixture.DisplayImportTests()
        self.base.setUp()
        self.addCleanup(self.base.tearDown)
        self.hub = self.base.hub
        self.assertEqual(self.base.send().status_code, 200)
        self.boveda = self.hub.display.boveda
        self.original = self.boveda.leer()
        self.shop = self.hub.boveda.leer()
        self.claims = {'uid': 'propietario-prueba'}
        firebase = mock.Mock()
        firebase.web_config = {'authDomain': 'synthetic.example'}
        firebase.verify_session.side_effect = lambda ck: self.claims.copy() if ck == 'sesion-prueba' else None
        self.app = nube.create_app(nube.Settings(self.base.base, 'synthetic-session-secret-'*3, '',
                                   self.base.folder.name, self.base.folder.name, auth_provider='firebase'),
                                   self.hub, firebase)
        self.app.testing = True
        self.client = self.app.test_client()
        self.client.set_cookie('__session', 'sesion-prueba', domain='corte.example', secure=True)
        self.scope = nube.opaque_client_scopes(self.claims, self.shop['open_id'])['cache_scope']
        self.headers = {**self.base.headers, 'X-Corte-Cache-Scope': self.scope}
        self.grant = {'open_id': self.original['open_id'], 'access_token': 'nuevo-token-sintetico',
                      'refresh_token': 'nueva-renovacion-sintetica', 'expires_in': 7200,
                      'refresh_expires_in': 999999, 'scope': ','.join((*SCOPES, SCOPE_GESTION))}
        self.profile = self.base.profile()
        self.base.transport.manejar.reset_mock()
        def proveedor(method, url, headers, body):
            ruta = urlsplit(url).path
            if ruta == P_TOKEN:
                self.assertEqual(parse_qs(body.decode())['grant_type'], ['authorization_code'])
                return 200, self.grant.copy()
            if ruta == P_USUARIO:
                self.assertEqual(headers['Authorization'], 'Bearer '+self.grant['access_token'])
                return self.profile
            self.fail('Solicitud inesperada de TikTok')
        self.base.transport.manejar.side_effect = proveedor

    def start(self, *, client=None, headers=None, data=None):
        return (client or self.client).post('/api/display/autorizar-gestion', base_url=self.base.base,
                                            headers=self.headers if headers is None else headers,
                                            json={'confirmar': True} if data is None else data)

    def retorno(self, state, extras=None):
        return self.client.get('/oauth/tiktok', base_url=self.base.base,
                               query_string={'state': state, **(extras or {'code': 'synthetic-code'})})

    def intento(self):
        inicio = self.start()
        self.assertEqual(inicio.status_code, 200, inicio.text)
        query = parse_qs(urlsplit(inicio.json['url']).query)
        self.assertEqual(query['scope'], [','.join((*SCOPES, SCOPE_GESTION))])
        self.assertEqual(query['redirect_uri'], [self.base.base+'/oauth/tiktok'])
        self.assertIn('code_challenge', query)
        return query['state'][0]

    def test_opcional_conserva_cuenta_y_reemplaza_solo_el_grant_display_tras_verificar(self):
        normal = self.hub.display.iniciar_conexion()['url']
        self.assertEqual(parse_qs(urlsplit(normal).query)['scope'], [','.join(SCOPES)])
        self.assertFalse(self.hub.display.estado()['video_manage_concedido'])
        state = self.intento()
        self.assertEqual(self.boveda.leer(), self.original)
        resp = self.retorno(state)
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn('/#/ajustes/metricas', resp.text)
        self.assertTrue(self.hub.display.estado()['video_manage_concedido'])
        self.assertEqual(self.boveda.leer()['refresh_token'], self.grant['refresh_token'])
        self.assertEqual(self.hub.boveda.leer(), self.shop)
        self.assertEqual(self.retorno(state).status_code, 200)
        self.assertEqual(self.base.transport.manejar.call_count, 2)
        self.assertNotIn(self.grant['access_token'], resp.text)
        self.assertNotIn(self.grant['refresh_token'], resp.text)

    def test_exige_sesion_web_del_propietario_scope_y_confirmacion(self):
        self.assertEqual(self.start(client=self.app.test_client()).status_code, 401)
        self.assertEqual(self.start(headers=self.base.headers).status_code, 409)
        self.assertEqual(self.start(data={'confirmar': 1}).status_code, 422)
        self.assertEqual(self.start(headers={**self.headers, 'Origin': 'https://otro.example'}).status_code, 403)
        state = self.intento()
        anon = self.app.test_client().get('/oauth/tiktok', base_url=self.base.base,
                                          query_string={'state':state, 'code':'sintetico'})
        self.assertEqual(anon.status_code, 401)
        self.claims['uid'] = 'otro-propietario'
        self.assertEqual(self.retorno(state).status_code, 409)
        self.base.transport.manejar.assert_not_called()
        self.assertEqual(self.boveda.leer(), self.original)

    def test_cancelar_perder_lectura_o_cambiar_de_cuenta_preserva_grant_sin_revocarlo(self):
        resp = self.retorno(self.intento(), {'error': 'access_denied'})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(self.boveda.leer(), self.original)
        self.base.transport.manejar.assert_not_called()
        for cambio, esperado in (({'scope': ','.join(SCOPES)},403),
                                 ({'scope': ','.join(s for s in (*SCOPES,SCOPE_GESTION) if s!='user.info.stats')},403),
                                 ({'open_id': 'otra-cuenta'},409)):
            with self.subTest(cambio=cambio), mock.patch.dict(self.grant,cambio):
                self.assertEqual(self.retorno(self.intento()).status_code, esperado)
                self.assertEqual(self.boveda.leer(), self.original)
        self.profile = self.base.profile('otro_usuario')
        self.assertEqual(self.retorno(self.intento()).status_code, 409)
        self.assertEqual(self.boveda.leer(), self.original)
        self.assertEqual(self.hub.boveda.leer(), self.shop)
        self.assertNotIn(P_REVOCAR, [urlsplit(c.args[1]).path for c in self.base.transport.manejar.call_args_list])

    def test_revalida_cuenta_del_catalogo_y_shop_despues_de_la_consulta_remota(self):
        state = self.intento()
        proveedor = self.base.transport.manejar.side_effect
        def cambiar_shop(method, url, headers, body):
            res = proveedor(method, url, headers, body)
            if urlsplit(url).path == P_USUARIO:
                self.hub.boveda.mutar(lambda d: d.update(open_id='otro-id-shop'), True)
            return res
        self.base.transport.manejar.side_effect = cambiar_shop
        self.assertEqual(self.retorno(state).status_code, 409)
        self.assertEqual(self.boveda.leer(), self.original)

    def test_archivo_importado_no_acredita_un_permiso_de_gestion_sin_confirmacion_de_tiktok(self):
        self.boveda.mutar(lambda d: d.update(scopes=[*SCOPES, SCOPE_GESTION], origen='importado'))
        self.assertFalse(self.hub.display.estado()['video_manage_concedido'])
        self.base.transport.manejar.side_effect = [(200,self.grant)]
        self.hub.display.cliente.refrescar()
        self.assertTrue(self.hub.display.estado()['video_manage_concedido'])
        self.base.transport.manejar.side_effect = [(200, {**self.grant, 'scope': ''})]
        self.hub.display.cliente.refrescar()
        self.assertFalse(self.hub.display.estado()['video_manage_concedido'])
        self.assertEqual(self.hub.display.estado()['scopes'], list(SCOPES))
