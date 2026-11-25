"""Two browser hosts, the real gateway and backend, and a local Firebase double."""
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

from urllib3._collections import HTTPHeaderDict

from cloud.app import Settings, create_app
from cloud.gateway import GatewaySettings
from cloud.gateway import create_app as create_gateway
from cloud.web_origins import OFFICIAL_CONNECTIONS, web_origins

CANONICAL = 'https://corte-test.web.app'
STUDIO = 'https://corte-estudio.vercel.app'
LOGIN = '/api/cloud/login'
SESSION = '/api/cloud/session'


class WebOriginsTests(unittest.TestCase):
    def setUp(self):
        self.folder = self.enterContext(tempfile.TemporaryDirectory())
        self.hub = Mock()
        self.hub._candado_mutacion = threading.RLock()
        self.hub.boveda.leer.return_value = {'open_id': 'synthetic-shop-creator'}
        self.firebase = Mock()
        self.firebase.web_config = {'projectId': 'synthetic-corte', 'authDomain': 'corte-test.firebaseapp.com'}
        self.firebase.create_session.side_effect = lambda id_token: id_token + '-session'
        self.firebase.verify_session.side_effect = lambda cookie: (
            {'uid': 'synthetic-owner'} if cookie.endswith('-session') else None
        )
        self.gateway = self.make_gateway(frozenset({STUDIO}))

    def make_gateway(self, allowed):
        settings = Settings(CANONICAL, 'synthetic-session-key-' * 3, '', self.folder, self.folder,
                            auth_provider='firebase', web_origins=allowed)
        # Only the downstream browser owns cookies, just like requests.Session per upstream call.
        self.backend = create_app(settings, self.hub, self.firebase).test_client(use_cookies=False)

        def upstream(method, url, *, data, headers, **kwargs):
            target = urlsplit(url)
            path = target.path + ('?' + target.query if target.query else '')
            response = self.backend.open(path, method=method, base_url=CANONICAL, data=data, headers=headers)
            raw_headers = HTTPHeaderDict()
            for key, value in response.headers:
                raw_headers.add(key, value)
            return Mock(status_code=response.status_code, headers=response.headers,
                        raw=Mock(headers=raw_headers, stream=Mock(return_value=iter([response.data]))))

        transport = Mock()
        transport.request.side_effect = upstream
        return create_gateway(GatewaySettings('http://10.73.0.10:8080', CANONICAL), transport).test_client()

    @staticmethod
    def headers(origin):
        return {'Origin': origin, 'X-CH-Hub': '1'}

    def login(self, origin):
        token = 'synthetic-google-id-token-' + urlsplit(origin).hostname
        return self.gateway.post(LOGIN, base_url=origin, headers=self.headers(origin), json={'id_token': token})

    def test_default_disabled_and_exact_list(self):
        self.assertEqual(web_origins(''), frozenset())
        self.assertEqual(web_origins(f'{STUDIO}, https://studio.corte.example'),
                         {STUDIO, 'https://studio.corte.example'})
        for value in ('https://*.vercel.app', 'http://studio.example', 'https://studio.example:443',
                      'https://studio.example/', 'https://studio.example?site=a', 'https://user@studio.example',
                      'https://studio.example#x', 'https://studio.example.', 'https://Studio.example',
                      'https://studio.example\n', 'null', 'https://localhost', f'{STUDIO},'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                web_origins(value)
        with patch.dict('os.environ', {'CORTE_PUBLIC_URL': CANONICAL, 'CORTE_SESSION_SECRET': 'test-' * 12,
                                       'CORTE_ENCRYPTION_KEY': 'synthetic-' * 5}, clear=True):
            self.assertEqual(Settings.from_env().web_origins, frozenset())
            with patch.dict('os.environ', {'CORTE_WEB_ORIGINS': STUDIO}):
                self.assertEqual(Settings.from_env().web_origins, {STUDIO})
        self.gateway = self.make_gateway(frozenset())
        self.assertEqual(self.login(STUDIO).status_code, 403)
        self.assertNotIn('origen_conexiones', self.gateway.get(SESSION, base_url=CANONICAL).json)
        self.assertEqual(self.login(CANONICAL).status_code, 200)

    def test_cookie_is_host_only_and_logout_has_independent_browser_session(self):
        login = self.login(STUDIO)
        self.assertEqual(login.status_code, 200, login.text)
        cookie, = login.headers.getlist('Set-Cookie')
        self.assertTrue(cookie.startswith('__session='))
        for attribute in ('Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=43200'):
            self.assertIn(attribute, cookie)
        self.assertNotIn('domain=', cookie.lower())
        self.assertNotIn('Access-Control-Allow-Origin', login.headers)
        for origin, active in ((STUDIO, True), (CANONICAL, False), ('https://another.vercel.app', False)):
            state = self.gateway.get(SESSION, base_url=origin).json
            self.assertEqual(state['authenticated'], active)
            self.assertEqual(state['origen_conexiones'], CANONICAL)
        self.assertEqual(self.login(CANONICAL).status_code, 200)
        studio = self.gateway.get(SESSION, base_url=STUDIO).json
        official = self.gateway.get(SESSION, base_url=CANONICAL).json
        self.assertEqual((studio['owner_scope'], studio['cache_scope']),
                         (official['owner_scope'], official['cache_scope']))
        logout = self.gateway.post('/api/cloud/logout', base_url=STUDIO, headers=self.headers(STUDIO), json={})
        self.assertEqual(logout.status_code, 200)
        self.firebase.revoke.assert_called_once_with({'uid': 'synthetic-owner'},
                                                    'synthetic-google-id-token-corte-estudio.vercel.app-session')
        self.assertFalse(self.gateway.get(SESSION, base_url=STUDIO).json['authenticated'])
        self.assertTrue(self.gateway.get(SESSION, base_url=CANONICAL).json['authenticated'])

    def test_mutations_require_exact_origin_header_marker_and_canonical_upstream_host(self):
        direct = self.backend.get(SESSION, base_url=STUDIO)
        self.assertEqual(direct.status_code, 400)  # Flask TRUSTED_HOSTS
        for headers in ({}, {'X-CH-Hub': '1'}, {'Origin': STUDIO}, self.headers('null'),
                        self.headers(STUDIO + '.example'), self.headers('https://preview-corte-estudio.vercel.app'),
                        self.headers('http://corte-estudio.vercel.app')):
            with self.subTest(headers=headers):
                result = self.gateway.post(LOGIN, base_url=STUDIO, headers=headers,
                                           json={'id_token': 'synthetic-credential-for-test'})
                self.assertEqual(result.status_code, 403)
        self.firebase.create_session.assert_not_called()
        for path in ('/api/native/auth/start', '/api/native/auth/google', '/api/native/auth/windows/exchange'):
            with self.subTest(path=path):
                self.assertEqual(self.gateway.post(path, base_url=STUDIO, headers=self.headers(STUDIO),
                                                  json={}).status_code, 403)

    def test_connections_require_login_then_offer_fixed_page_in_canonical_origin(self):
        for path in OFFICIAL_CONNECTIONS:
            response = self.gateway.post(path, base_url=STUDIO, headers=self.headers(STUDIO), json={})
            self.assertEqual(response.status_code, 401, path)
        self.assertEqual(self.login(STUDIO).status_code, 200)
        expected = {
            '/api/auth/link': '/#/ajustes/tiktok', '/api/auth/canjear': '/#/ajustes/tiktok',
            '/api/display/conectar': '/#/ajustes/metricas', '/api/display/autorizar-gestion': '/#/ajustes/metricas',
            '/api/comunidad/business/autorizar': '/#/ajustes/comunidad',
            '/api/comunidad/shop/autorizar': '/#/ajustes/comunidad',
            '/api/tendencias/conexion/autorizar': '/#/tendencias?conexion=1',
        }
        self.assertEqual(OFFICIAL_CONNECTIONS, expected)
        for path, page in expected.items():
            with self.subTest(path=path):
                response = self.gateway.post(path + '?return_to=https://other.example', base_url=STUDIO,
                                             headers=self.headers(STUDIO), json={'return_to': 'https://other.example'})
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json['error']['codigo'], 'origen_oficial_requerido')
                self.assertEqual(response.json['error']['detalle'], {'url': CANONICAL + page})
                self.assertNotIn('Location', response.headers)
