"""Gunicorn y el hub reales, con procesos y almacenamiento temporales de Linux."""
from __future__ import annotations

import http.client
import io
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from werkzeug.security import generate_password_hash

from cloud.vercel_runtime.wsgi import GatewayOnly
from cloud.vercel_runtime import drain, storage
from cloud.creator_integration import CreatorIntegrations
from cloud import discovery_connection
from creatorhub import guiones_vertex

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = 'https://estudio.example.test'


@unittest.skipUnless(sys.platform == 'linux', 'El runtime de Sandbox es Linux.')
class RuntimeTests(unittest.TestCase):
    def test_mount_restore_and_exclusive_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            with self.assertRaises(RuntimeError):
                storage.require_drive(directory)
            lock = storage.acquire(directory)
            try:
                with self.assertRaises(BlockingIOError):
                    storage.acquire(directory)
                with self.assertRaises(RuntimeError):
                    storage.check_dataset(directory, 'existing')
                storage.check_dataset(directory, 'new')
                (directory / '.traslado-cutgc').touch()
                with self.assertRaisesRegex(RuntimeError, 'restauración'):
                    storage.check_dataset(directory, 'new')
            finally:
                os.close(lock)

    def test_normalizes_authenticated_hop(self):
        result = {}

        def downstream(environ, start):
            result.update(environ)
            start('200 OK', [])
            return []

        app = GatewayOnly(downstream, b'dummy-test-secret', ORIGIN)
        request = {'HTTP_X_CORTE_RUNTIME_SECRET': 'dummy-test-secret', 'HTTP_X_CORTE_CLIENT_IP': '2001:db8::1',
                   'HTTP_HOST': 'otro.example', 'HTTP_X_FORWARDED_FOR': '198.51.100.2',
                   'HTTP_X_GOOG_AUTHENTICATED_USER_EMAIL': 'otra', 'HTTP_X_FORWARDED_PROTO': 'http',
                   'HTTP_AUTHORIZATION': 'Bearer test', 'HTTP_COOKIE': 'sesion=de-prueba',
                   'HTTP_X_CORTE_EXPECTED_CREATOR': 'namespace', 'wsgi.input': io.BytesIO()}
        app(request, lambda status, headers: self.assertEqual(status, '200 OK'))
        self.assertEqual(result['HTTP_HOST'], 'estudio.example.test')
        self.assertEqual(result['wsgi.url_scheme'], 'https')
        self.assertEqual(result['REMOTE_ADDR'], '2001:db8::1')
        self.assertEqual(result['HTTP_AUTHORIZATION'], 'Bearer test')
        self.assertEqual(result['HTTP_X_CORTE_EXPECTED_CREATOR'], 'namespace')
        for key in ('HTTP_X_FORWARDED_FOR', 'HTTP_X_FORWARDED_PROTO', 'HTTP_X_GOOG_AUTHENTICATED_USER_EMAIL',
                    'HTTP_X_CORTE_CLIENT_IP', 'HTTP_X_CORTE_RUNTIME_SECRET'):
            self.assertNotIn(key, result)

    def test_google_integrations_without_compute_metadata(self):
        env = {'CORTE_RUNTIME': 'vercel-sandbox', 'CORTE_VERTEX_SERVICE_ACCOUNT_JSON': '{"type":"service_account"}',
               'CORTE_CREATOR_INTEGRATIONS_JSON': '{"environment":"production","approved_for_external_creators":true,"apps":{}}'}
        with patch.dict(os.environ, env, clear=True), patch('google.oauth2.service_account.Credentials.from_service_account_info') as load:
            self.assertIs(guiones_vertex._credenciales(), load.return_value)
            load.assert_called_once_with({'type': 'service_account'}, scopes=['https://www.googleapis.com/auth/cloud-platform'])
            self.assertIsNone(discovery_connection._managed_config())
            self.assertIsInstance(CreatorIntegrations.from_environment(), CreatorIntegrations)
        with patch.dict(os.environ, {'CORTE_RUNTIME': 'vercel-sandbox'}, clear=True):
            with self.assertRaisesRegex(ValueError, 'Vertex'):
                guiones_vertex._credenciales()

    def test_http_sqlite_restart_and_sse(self):
        with tempfile.TemporaryDirectory() as tmp:
            private = Path(tmp)
            data = private / 'drive'
            state = private / 'control-de-sesion'
            data.mkdir(mode=0o700)
            log = private / 'gunicorn.log'
            secret, password = secrets.token_urlsafe(32), secrets.token_urlsafe(20)
            with socket.socket() as reservation:
                reservation.bind(('127.0.0.1', 0))
                port = reservation.getsockname()[1]
            env = {**os.environ, 'CORTE_AUTH_PROVIDER': 'password', 'CORTE_PUBLIC_URL': ORIGIN,
                   'CORTE_PASSWORD_HASH': generate_password_hash(password), 'CORTE_DATA_DIR': str(data),
                   'CORTE_SESSION_SECRET': secrets.token_urlsafe(32), 'CORTE_ENCRYPTION_KEY': secrets.token_urlsafe(32),
                   'CORTE_VERCEL_RUNTIME_SECRET': secret, 'CORTE_UI_DIR': str(ROOT / 'ui/dist')}

            def request(method, path, *, headers=None, payload=None):
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
                try:
                    conn.request(method, path, None if payload is None else json.dumps(payload), headers or {})
                    response = conn.getresponse()
                    if path == '/api/events':
                        return response.status, dict(response.getheaders()), response.readline().strip()
                    return response.status, dict(response.getheaders()), response.read()
                finally:
                    conn.close()

            def run(mode, session=state):
                args = [sys.executable, '-c', 'import sys; from pathlib import Path; '
                        'from cloud.vercel_runtime.launch import serve; '
                        'serve(Path(sys.argv[1]), int(sys.argv[2]), Path(sys.argv[3]))',
                        str(data), str(port), str(session)]
                with log.open('ab') as output:
                    return subprocess.Popen(args, cwd=ROOT, env={**env, 'CORTE_VERCEL_DATA_MODE': mode},
                                            stdout=output, stderr=output)

            trusted = {'X-Corte-Runtime-Secret': secret, 'Origin': ORIGIN, 'X-CH-Hub': '1',
                       'Content-Type': 'application/json', 'Host': 'otra.example.test', 'X-Forwarded-Proto': 'http'}

            def wait_for_server(process):
                until = time.monotonic() + 15
                while time.monotonic() < until and process.poll() is None:
                    try:
                        status, _, body = request('GET', '/api/health', headers=trusted)
                        if status == 200:
                            self.assertEqual(json.loads(body), {'cloud': True, 'ok': True})
                            return
                    except (ConnectionError, OSError):
                        pass
                    time.sleep(0.08)
                self.fail(log.read_text()[-2500:])

            def stop(process):
                process.terminate()
                try:
                    process.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
                    self.fail('Gunicorn no cerró a tiempo.')

            first = run('new')
            try:
                wait_for_server(first)
                self.assertEqual(request('GET', '/api/health')[0], 403)
                self.assertEqual(request('GET', '/api/ajustes/pc', headers=trusted)[0], 401)
                duplicate = run('existing')
                self.assertNotEqual(duplicate.wait(timeout=5), 0)
                code, headers, _ = request('POST', '/api/cloud/login', headers=trusted, payload={'password': password})
                self.assertEqual(code, 200)
                signed = {**trusted, 'Cookie': headers['Set-Cookie'].split(';', 1)[0]}
                self.assertEqual(request('PATCH', '/api/ajustes/pc', headers={**signed, 'Origin': 'https://otra.example'},
                                         payload={'densidad': 'compacta'})[0], 403)
                code, _, body = request('PATCH', '/api/ajustes/pc', headers=signed, payload={'densidad': 'compacta'})
                self.assertEqual((code, json.loads(body)['densidad']), (200, 'compacta'))
                code, _, body = request('GET', '/api/events', headers=signed)
                self.assertEqual((code, body), (200, b'retry: 3000'))
                drain.drain(data, state)
                self.assertEqual(first.wait(timeout=5), 0)
                drain.drain(data, state)
                drained_request = run('existing')
                self.assertNotEqual(drained_request.wait(timeout=5), 0)
            finally:
                if first.poll() is None:
                    stop(first)
            restarted = run('existing', private / 'siguiente-sesion')
            try:
                wait_for_server(restarted)
                code, _, body = request('GET', '/api/ajustes/pc', headers=signed)
                self.assertEqual((code, json.loads(body)['densidad']), (200, 'compacta'))
            finally:
                stop(restarted)
