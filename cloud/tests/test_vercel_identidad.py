"""Identidad del runtime con Firebase Admin real, dos tokens ficticios y transporte Google simulado."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from google.auth.exceptions import RefreshError
from cloud.vercel_runtime import comprobar_identidad as checker, identidad
from cloud.firebase_service import credencial_admin
from creatorhub import guiones_vertex


ENV = {'CORTE_RUNTIME': 'vercel-sandbox', 'CUTGC_ENSAYO_ACCESO': '1', 'CUTGC_RUNTIME_GOOGLE_WIF': '1',
       'CORTE_IA_VERTEX_PROJECT': identidad.PROJECT, 'CORTE_FIREBASE_PROJECT_ID': identidad.PROJECT}
TOKEN = 'synthetic-token-for-qa-a'


class Response:
    def __init__(self, status, data):
        self.status_code = status
        self.data = data
        self.headers = {'Content-Type': 'application/json; charset=utf-8'}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def iter_content(self, size):
        yield json.dumps(self.data).encode()


class IdentityTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, ENV, clear=True))
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(dir='/dev/shm')))
        self.enterContext(patch.object(identidad, 'ACCESS_DIR', self.folder))
        self.http = self.enterContext(patch('requests.Session')).return_value.__enter__.return_value
        self.info(identidad.PRINCIPAL)
        self.cred = identidad.AccesoDelegado()
        self.enterContext(patch.object(identidad, '_create', return_value=self.cred))
        self.write()

    def write(self, token=TOKEN, ttl=600, **override):
        path = self.folder / 'reemplazo'
        timestamp = datetime.now(timezone.utc) + timedelta(seconds=ttl)
        path.write_text(json.dumps({'token': token, 'expiry': timestamp.isoformat().replace('+00:00', 'Z'),
                                   'service_account': identidad.PRINCIPAL, **override}))
        path.chmod(0o600)
        path.replace(self.folder / 'access.json')

    def info(self, email, verified=True):
        self.http.get.return_value = Response(200, {'email': email, 'id': '123456789012345678901', 'verified_email': verified})

    def test_real_selectors_share_credential_and_rotate_without_service_calls(self):
        cred = checker._client_credential()
        self.assertIs(cred, self.cred)
        self.assertIs(credencial_admin(identidad.PROJECT), guiones_vertex._credenciales())
        h = {}
        cred.before_request(None, 'GET', 'https://example.test', h)
        self.assertEqual(h['authorization'], 'Bearer ' + TOKEN)
        self.http.get.assert_called_once()
        newer = 'synthetic-token-for-qa-b'
        self.write(newer)
        cred.before_request(None, 'GET', 'https://example.test', h)
        self.assertEqual(h['authorization'], 'Bearer ' + newer)
        self.assertEqual(self.http.get.call_count, 2)
        for call in self.http.get.call_args_list:
            self.assertEqual(call.args, (identidad.USERINFO,))
            self.assertFalse(call.kwargs['allow_redirects'])
        self.http.post.assert_not_called()
        (self.folder / 'access.json').unlink()
        with self.assertRaises(RefreshError):
            cred.before_request(None, 'GET', 'https://example.test', {})
        self.assertIsNone(cred.token)

    def test_wrong_email_unverified_expired_or_wrong_account_rejects_without_service(self):
        for email, verified in [('lectura@example.test', True), (identidad.PRINCIPAL, False)]:
            self.info(email, verified)
            with self.assertRaises(RefreshError):
                checker._client_credential()
        self.info(identidad.PRINCIPAL)
        for ttl, data in [(-1, {}), (800, {}), (300, {'service_account': 'lectura@example.test'})]:
            self.write(ttl=ttl, **data)
            with self.assertRaises(RefreshError):
                checker._client_credential()
        self.http.post.assert_not_called()

    def test_no_extension_of_cached_token_and_private_file(self):
        self.cred.refresh(None)
        self.write(ttl=610)
        with self.assertRaises(RefreshError):
            self.cred.refresh(None)
        path = self.folder / 'access.json'
        for target in ('permisos', 'enlace', 'directorio'):
            self.write()
            if target == 'permisos':
                path.chmod(0o644)
            elif target == 'enlace':
                dest = self.folder / 'otro'
                path.rename(dest)
                path.symlink_to(dest)
            else:
                self.folder.chmod(0o755)
            with self.assertRaises(RefreshError):
                self.cred.refresh(None)
            self.folder.chmod(0o700)
            path.unlink()

    def test_fail_closed_on_wrong_project_conflicting_sources_missing_flags(self):
        for values in [{'CORTE_IA_VERTEX_PROJECT':'other'}, {'GOOGLE_APPLICATION_CREDENTIALS':'/tmp/example'},
                       {'CORTE_VERTEX_SERVICE_ACCOUNT_JSON':'{}'}, {'CUTGC_ENSAYO_ACCESO':'0'},
                       {'CORTE_RUNTIME':'desktop'}]:
            with self.subTest(values=values), patch.dict(os.environ, values), self.assertRaises(ValueError):
                guiones_vertex._credenciales()
        self.http.get.assert_not_called()

    def test_preflight_verifies_new_issue_in_the_same_process_without_a_service_call(self):
        newer = 'synthetic-fresh-credential-for-qa'
        with patch.object(checker, '_directory', return_value=self.folder), patch.object(
                checker.time, 'sleep', side_effect=lambda _: self.write(newer)):
            result = checker.check(False, 2)
        self.assertTrue(result['ok'] and result['renovada'])
        self.assertEqual(self.http.get.call_count, 2)
        self.assertEqual(self.cred.generacion, 2)
        self.assertNotIn(newer, json.dumps(result))
        self.http.post.assert_not_called()

    def test_preflight_repeats_without_reserving_or_sending(self):
        with patch.object(checker, '_directory', return_value=self.folder):
            for _ in range(2):
                self.assertTrue(checker.check(False)['ok'])
        self.assertFalse((self.folder / 'google-servicios-v1.reservado').exists())
        self.http.post.assert_not_called()

    def test_service_payloads_limited_to_one_validation_and_one_inference(self):
        self.http.post.side_effect = [Response(200, {'name':'projects/e-book-21589/messages/fake'}),
                Response(200, {'candidates':[{'finishReason':'STOP', 'content':{'parts':[{'text':'ENSAYO'}]}}]})]
        with patch.object(checker, '_directory', return_value=self.folder):
            self.assertTrue(checker.check(True)['ok'])
            self.assertTrue(checker.check(True)['reserva_preexistente'])
        self.assertEqual(self.http.post.call_count, 2)
        fcm, vertex = self.http.post.call_args_list
        self.assertEqual(fcm.kwargs['json'], {'validate_only':True, 'message':{
            'topic':'cutgc-ensayo-runtime', 'data':{'tipo':'validacion-sintetica'}}})
        self.assertIn('publishers/google/models/', vertex.args[0])
        for call in (fcm, vertex):
            self.assertFalse(call.kwargs['allow_redirects'])
        self.assertEqual(self.http.mount.call_args.args[1].max_retries.total, 0)

    def test_timeout_and_403_do_not_replay_in_new_instance(self):
        self.http.post.side_effect = [TimeoutError(), Response(403, {'error':'never expose this'})]
        with patch.object(checker, '_directory', return_value=self.folder):
            result = checker.check(True)
            self.assertFalse(result['ok'])
            self.assertEqual(result['fcm']['http'], None)
            self.assertEqual(result['vertex']['http'], 403)
            self.assertTrue(checker.check(True)['reserva_preexistente'])
        self.assertEqual(self.http.post.call_count, 2)
        self.assertNotIn('never expose', json.dumps(result))
        self.assertNotIn(TOKEN, json.dumps(result))

    def test_service_reservation_is_exclusive_under_concurrency(self):
        with ThreadPoolExecutor(8) as pool:
            received = list(pool.map(lambda _: checker._reserve(self.folder), range(24)))
        self.assertEqual(received.count(True), 1)

    def test_invalid_marker_or_principal_stops_before_any_service_request(self):
        self.info('wrong-account@example.test')
        with patch.object(checker, '_directory', return_value=self.folder), self.assertRaises(RefreshError):
            checker.check(True)
        with patch.object(checker, '_directory', side_effect=ValueError()), self.assertRaises(ValueError):
            checker.check(True)
        self.assertFalse((self.folder / 'google-servicios-v1.reservado').exists())
        self.http.post.assert_not_called()


if __name__ == '__main__':
    unittest.main()
