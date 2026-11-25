import base64
import json
import os
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from flask import Flask, g, request
import google_crc32c
from werkzeug.security import generate_password_hash

from cloud.app import Settings, create_app
from cloud.business_transport import BusinessTransport
from cloud.discovery_connection import CALLBACK, ENTRY, PREFIX, VIEW, install_connection
from creatorhub.errores import ErrorDominio


class DiscoveryConnectionTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, {
            'CORTE_ENCRYPTION_KEY': 'synthetic-encryption-key-' * 2,
            'CORTE_TIKTOK_DISCOVERY_APP_ID': '44001',
            'CORTE_TIKTOK_DISCOVERY_APP_SECRET': 'synthetic-app-secret',
            'CORTE_TIKTOK_DISCOVERY_ADVERTISER_ID': '', 'CORTE_TIKTOK_DISCOVERY_ACCESS_TOKEN': '',
        }))
        self.app = Flask(__name__)
        self.app.secret_key = 'synthetic-session-key'
        self.app.config['TESTING'] = True
        self.hub = SimpleNamespace(_candado_mutacion=threading.RLock(), rutas=SimpleNamespace(secretos=self.dir))
        self.transport = Mock()
        self.client = BusinessTransport(self.transport)
        self.connection = install_connection(self.app, self.hub, 'https://cutgc.test', self.dir,
                                             is_owner=lambda: g.firebase_claims['uid'] == 'owner', client=self.client)
        self.sessions = {'owner-a': 'owner', 'owner-b': 'owner', 'guest-a': 'guest'}

        @self.app.before_request
        def identify():
            user = self.sessions.get(request.cookies.get('__session'))
            if user:
                g.firebase_claims = {'uid': user}
                g.creator_key = 'single'  # Workers también pueden compartir una sola instancia del hub.
            elif request.path.startswith(('/api/', '/oauth/')):
                return {'error': 'sesion_requerida'}, 401

        @self.app.errorhandler(ErrorDominio)
        def error(exc):
            return {'error': exc.codigo}, exc.http

        @self.app.get('/api/usar')
        def use():
            advertiser, token = self.connection.credentials()
            self.used = (advertiser, token)
            return {'anunciante': advertiser}

        self.owner = self.account('owner-a')
        self.guest = self.account('guest-a')

    def account(self, cookie):
        client = self.app.test_client()
        client.set_cookie('__session', cookie)
        return client

    def start(self, client=None):
        response = (client or self.owner).post(PREFIX + '/autorizar', json={})
        self.assertEqual(response.status_code, 200)
        url = urlsplit(response.json['url'])
        self.assertEqual((url.scheme, url.netloc, url.path), ('https', 'business-api.tiktok.com', '/portal/auth'))
        query = parse_qs(url.query)
        self.assertEqual(query['app_id'], ['44001'])
        self.assertEqual(query['redirect_uri'], ['https://cutgc.test/oauth/tendencias'])
        self.assertNotIn('secret', query)
        return query['state'][0]

    def complete(self, state, client=None, **args):
        return (client or self.owner).get(CALLBACK, query_string=dict(state=state, **args))

    def reply(self, ids):
        self.transport.return_value = (200, json.dumps(dict(code=0, data=dict(
            access_token='synthetic-user-grant', advertiser_ids=ids, scope=[4]))).encode())

    def test_oauth_contract_encrypted_storage_and_one_time_state(self):
        self.reply(['19001'])
        state = self.start()
        result = self.complete(state, auth_code='advertiser-code', code='other-code')
        self.assertEqual((result.status_code, result.location), (303, ENTRY))
        method, path, headers, body = self.transport.call_args.args
        self.assertEqual((method, path), ('POST', '/open_api/v1.3/oauth2/access_token/'))
        self.assertEqual(headers['Content-Type'], 'application/json')
        self.assertEqual(json.loads(body), dict(app_id='44001', secret='synthetic-app-secret', auth_code='advertiser-code',
                                               return_advertiser_ids=True))
        self.assertEqual(self.complete(state, auth_code='again').status_code, 400)
        self.assertEqual(self.transport.call_count, 1)
        status = self.owner.get(PREFIX + '/estado')
        self.assertTrue(status.json['conectado'])
        self.assertNotIn(b'synthetic-user-grant', status.data)
        self.assertEqual(self.owner.get('/api/usar').json['anunciante'], '19001')
        self.assertEqual(self.used, ('19001', 'synthetic-user-grant'))
        for f in self.dir.glob('*.aesgcm'):
            self.assertNotIn(b'synthetic-user-grant', f.read_bytes())
            self.assertNotIn(state.encode(), f.read_bytes())
        self.assertTrue(list(self.dir.glob('*.aesgcm')))

    def test_explicit_advertiser_selection_and_tenant_isolation(self):
        self.reply(['100', '101'])
        state = self.start()
        self.assertEqual(self.complete(state, self.guest, auth_code='stolen').status_code, 400)
        self.assertEqual(self.complete(state, self.account('owner-b'), auth_code='other-session').status_code, 400)
        self.transport.assert_not_called()
        self.assertEqual(self.complete(state, auth_code='authorized').status_code, 303)
        status = self.owner.get(PREFIX + '/estado').json
        self.assertEqual((status['conectado'], status['requiere_seleccion'], status['anunciantes']), (False, True, ['100', '101']))
        self.assertEqual(self.owner.get('/api/usar').json['error'], 'anunciante_pendiente')
        self.assertEqual(self.guest.get(PREFIX + '/estado').json['anunciantes'], [])
        for client, chosen in ((self.owner, '102'), (self.guest, '100')):
            self.assertEqual(client.post(PREFIX + '/elegir', json={'advertiser_id': chosen}).status_code, 422)
        self.assertEqual(self.owner.post(PREFIX + '/elegir', json={'advertiser_id': '101'}).json['anunciante_id'], '101')
        self.assertEqual(self.owner.get('/api/usar').json['anunciante'], '101')

    def test_failed_reauthorization_preserves_grant_and_does_not_leak(self):
        self.reply(['192'])
        self.complete(self.start(), auth_code='first')
        denied = self.start()
        response = self.complete(denied, error='untrusted-provider-message')
        self.assertEqual(response.status_code, 400)
        self.assertNotIn(b'untrusted-provider-message', response.data)
        self.assertEqual(self.complete(denied, auth_code='retry').status_code, 400)
        self.transport.return_value = (200, b'{"code":40001,"message":"secret-text","data":{}}')
        response = self.complete(self.start(), auth_code='sensitive-code')
        self.assertEqual(response.status_code, 403)
        self.assertNotIn(b'secret-text', response.data)
        self.assertNotIn(b'sensitive-code', response.data)
        self.reply([])
        self.assertEqual(self.complete(self.start(), auth_code='no-advertisers').status_code, 403)
        self.assertEqual(self.owner.get('/api/usar').json['anunciante'], '192')

    def test_expiry_replaced_nonce_and_callback_parameter_pollution(self):
        first = self.start()
        with patch('cloud.discovery_connection.time.time', return_value=2000):
            second = self.start()
        with patch('cloud.discovery_connection.time.time', return_value=2001):
            self.assertEqual(self.complete(first, auth_code='wrong').status_code, 400)
            doubled = self.owner.get(CALLBACK, query_string=[('state', second), ('state', second), ('auth_code', 'c')])
            self.assertEqual(doubled.status_code, 400)
        with patch('cloud.discovery_connection.time.time', return_value=2600):
            self.assertEqual(self.complete(second, auth_code='late').status_code, 400)
        self.transport.assert_not_called()

    def test_owner_credentials_exclusive_and_fixed_entry(self):
        with patch.dict(os.environ, CORTE_TIKTOK_DISCOVERY_ADVERTISER_ID='1912',
                        CORTE_TIKTOK_DISCOVERY_ACCESS_TOKEN='synthetic-owner-grant'):
            self.assertEqual(self.owner.get('/api/usar').json['anunciante'], '1912')
            self.assertEqual(self.guest.get('/api/usar').status_code, 409)
            self.assertFalse(self.guest.get(PREFIX + '/estado').json['conectado'])
            self.assertNotIn(b'synthetic-owner-grant', self.owner.get(PREFIX + '/estado').data)
        anonymous = self.app.test_client()
        self.assertEqual(anonymous.get(PREFIX + '/estado').status_code, 401)
        self.assertEqual(anonymous.get('/conexion/tendencias?next=https://invalid.test').location, VIEW)

    def test_private_managed_config_validates_and_caches_only_the_expected_secret(self):
        from cloud import discovery_connection as dc
        env = {'CORTE_AUTH_PROVIDER': 'firebase', 'GOOGLE_CLOUD_PROJECT': 'test-project',
               'CORTE_FIREBASE_PROJECT_ID': 'test-project'}
        raw = b'{"app_id":"44001","app_secret":"synthetic-app-secret"}'
        payload = {'data': base64.b64encode(raw).decode(), 'dataCrc32c': str(google_crc32c.value(raw))}
        with patch.dict(os.environ, env), patch.object(dc, '_secret_cache', None), patch.object(dc, '_google_json') as fetch:
            fetch.side_effect = [{'access_token': 'synthetic-vm-identity'}, {'payload': payload}]
            self.assertEqual(dc._managed_config(), ('44001', 'synthetic-app-secret'))
            self.assertEqual(dc._managed_config(), ('44001', 'synthetic-app-secret'))
            self.assertEqual(fetch.call_count, 2)
            self.assertEqual(fetch.call_args.args[1], '/v1/projects/test-project/secrets/corte-tiktok-discovery-app/versions/latest:access')
        with patch.dict(os.environ, env), patch.object(dc, '_secret_cache', None), patch.object(dc, '_google_json') as fetch:
            fetch.side_effect = [{'access_token': 'synthetic-vm-identity'}, {'payload': {**payload, 'dataCrc32c': '0'}}]
            with self.assertRaises(dc.ErrorDominio) as invalid:
                dc._managed_config()
            self.assertEqual(invalid.exception.http, 503)
        with patch.dict(os.environ, {**env, 'GOOGLE_CLOUD_PROJECT': 'unrelated-project'}), patch.object(dc, '_google_json') as fetch:
            self.assertIsNone(dc._managed_config())
            fetch.assert_not_called()

    def test_private_file_and_missing_configuration(self):
        with patch.dict(os.environ, CORTE_TIKTOK_DISCOVERY_APP_ID='', CORTE_TIKTOK_DISCOVERY_APP_SECRET=''):
            self.assertFalse(self.owner.get(PREFIX + '/estado').json['configurado'])
            self.assertEqual(self.owner.get('/api/usar').json['error'], 'configuracion_pendiente')
            self.assertEqual(self.owner.post(PREFIX + '/autorizar', json={}).status_code, 409)
            config = self.dir / 'tiktok-discovery.json'
            config.write_text(json.dumps(dict(app_id='44001', app_secret='private-app-secret')))
            config.chmod(0o600)
            self.start()
            self.assertNotIn(b'private-app-secret', self.owner.get(PREFIX + '/estado').data)
            if os.name == 'posix':
                config.chmod(0o644)
                self.assertEqual(self.owner.post(PREFIX + '/autorizar', json={}).status_code, 503)
        with patch.dict(os.environ, CORTE_ENCRYPTION_KEY=''), patch('cloud.discovery_connection.BovedaNube') as vault:
            self.assertEqual(self.owner.get(PREFIX + '/estado').status_code, 503)
            vault.assert_not_called()

    def test_real_cloud_password_gate_origin_and_same_browser(self):
        base = 'https://cutgc.test'
        settings = Settings(base, 'synthetic-session-' * 3, generate_password_hash('test-password'),
                            str(self.dir), str(self.dir))
        cloud_hub = Mock()
        cloud_hub._candado_mutacion, cloud_hub.rutas = self.hub._candado_mutacion, self.hub.rutas
        app = create_app(settings, cloud_hub)
        first, second = app.test_client(), app.test_client()
        headers = {'Origin': base, 'X-CH-Hub': '1'}
        self.assertEqual(first.get(PREFIX + '/estado', base_url=base).status_code, 401)
        self.assertEqual(first.get(CALLBACK, base_url=base).status_code, 401)
        for client in (first, second):
            self.assertEqual(client.post('/api/cloud/login', json={'password': 'test-password'},
                                         base_url=base, headers=headers).status_code, 200)
        self.assertEqual(first.post(PREFIX + '/autorizar', json={}, base_url=base).status_code, 403)
        link = first.post(PREFIX + '/autorizar', json={}, base_url=base, headers=headers)
        state = parse_qs(urlsplit(link.json['url']).query)['state'][0]
        params = {'state': state, 'auth_code': 'synthetic-code'}
        with patch.object(BusinessTransport, '_call', return_value={'access_token': 'synthetic-token', 'advertiser_ids': ['239']}) as call:
            self.assertEqual(second.get(CALLBACK, query_string=params, base_url=base).status_code, 400)
            call.assert_not_called()
            self.assertEqual(first.get(CALLBACK, query_string=params, base_url=base).status_code, 303)
            call.assert_called_once()
        self.assertEqual(first.get(PREFIX + '/estado', base_url=base).json['anunciante_id'], '239')
