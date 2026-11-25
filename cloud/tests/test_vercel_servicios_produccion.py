"""Flask, Firebase Admin y google-auth reales con transporte HTTP sólo en memoria."""
import json
import os
import sqlite3
import tempfile
import threading
import time
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock, patch

import firebase_admin
import requests
from creatorhub import guiones_vertex
from firebase_admin import auth

from cloud.app import create_app
from cloud.firebase_service import FirebaseServices
from cloud.push_service import credencial_fcm, firebase_sender
from cloud.vercel_runtime import identidad, publicar_acceso

ORIGIN = 'https://cutgc-estudio.vercel.app'
COOKIE_URL = f'https://identitytoolkit.googleapis.com/v1/projects/{identidad.PROJECT}:createSessionCookie'
FCM_URL = f'https://fcm.googleapis.com/v1/projects/{identidad.PROJECT}/messages:send'
VERTEX_URL = (f'https://aiplatform.googleapis.com/v1/projects/{identidad.PROJECT}/locations/global/'
              f'publishers/google/models/{guiones_vertex.MODELO}:generateContent')


class ServiciosProduccion(unittest.TestCase):
    def setUp(self):
        # Firebase Admin conserva las aplicaciones con nombre entre pruebas del mismo proceso.
        self.enterContext(patch.dict(firebase_admin._apps, clear=True))
        self.drive = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.ram = Path(self.enterContext(tempfile.TemporaryDirectory(dir='/dev/shm')))
        self.enterContext(patch.dict(os.environ, {
            'CUTGC_WIF_PRODUCCION': '1', 'CUTGC_RUNTIME_GOOGLE_WIF': '1',
            'CORTE_RUNTIME': 'vercel-sandbox', 'CUTGC_WEB_ORIGIN': ORIGIN, 'CORTE_PUBLIC_URL': ORIGIN,
            'CUTGC_DRIVE_NAME': 'cutgc-estudio', 'CUTGC_SANDBOX_NAME': 'cutgc-estudio',
            'CORTE_VERCEL_DATA_MODE': 'existing', 'CORTE_DATA_DIR': str(self.drive),
            'CORTE_AUTH_PROVIDER': 'firebase', 'CORTE_OWNER_UID': 'titular-ficticio',
            'CORTE_FIREBASE_PROJECT_ID': identidad.PROJECT, 'CORTE_IA_VERTEX_PROJECT': identidad.PROJECT,
            'GOOGLE_CLOUD_PROJECT': identidad.PROJECT,
            'CORTE_SESSION_SECRET': 'secreto-sintetico-para-esta-prueba' * 2,
            'CORTE_ENCRYPTION_KEY': 'cifrado-sintetico-para-esta-prueba' * 2,
            'CORTE_FIREBASE_WEB_CONFIG': json.dumps({'apiKey': 'clave-publica-ficticia', 'appId': 'app-ficticia',
                                                     'authDomain': 'auth.example.test', 'projectId': identidad.PROJECT}),
        }, clear=True))
        self.enterContext(patch.object(identidad, 'MOUNT', self.drive))
        self.enterContext(patch.object(identidad, 'require_drive', autospec=True))
        self.enterContext(patch.object(identidad, 'ACCESS_DIR', self.ram))
        (self.drive / 'datos').mkdir()
        db = sqlite3.connect(self.drive / 'datos/hub.sqlite')
        db.execute('CREATE TABLE sync_ejecuciones (id INTEGER PRIMARY KEY)')
        db.close()
        identidad._create.cache_clear()
        self.addCleanup(identidad._create.cache_clear)
        self.calls = []
        self.script = {'gancho': 'Inicio', 'texto': 'Escena', 'tomas': ['Plano'], 'descripcion': 'Prueba'}
        self.enterContext(patch('requests.sessions.Session.send', autospec=True, side_effect=self.provider))
        self.connect = self.enterContext(patch('socket.socket.connect', side_effect=AssertionError('Red deshabilitada')))
        self.addCleanup(self.connect.assert_not_called)

    def publish(self, token, ttl):
        expiry = datetime.now(UTC) + timedelta(seconds=ttl)
        record = {'token': token, 'expiry': expiry.isoformat().replace('+00:00', 'Z'), 'service_account': identidad.PRINCIPAL}
        publicar_acceso.install(self.ram, json.dumps(record).encode())

    def provider(self, session, req, **kwargs):
        body = json.loads(req.body) if req.body else None
        self.calls.append((req.method, req.url, req.headers['Authorization'], body))
        if req.url == identidad.USERINFO:
            data = {'email': identidad.PRINCIPAL, 'verified_email': True, 'id': '123456789'}
        elif req.url == COOKIE_URL:
            data = {'sessionCookie': 'cookie-ficticia-del-titular'}
        elif req.url == FCM_URL:
            data = {'name': 'message-ficticio'}
        elif req.url == VERTEX_URL:
            parts = [{'text': json.dumps([{'posicion': 0, **self.script}])}]
            data = {'candidates': [{'finishReason': 'STOP', 'content': {'parts': parts}}]}
        else:
            self.fail('El transporte recibió una ruta fuera de las cuatro operaciones esperadas')
        response = requests.Response()
        response.status_code = 200
        response.url = req.url
        response.request = req
        response.headers['Content-Type'] = 'application/json'
        response._content = json.dumps(data).encode()
        response._content_consumed = True
        return response

    def test_login_notificacion_y_guion_usan_dos_emisiones_de_la_misma_fuente(self):
        first = 'emision-sintetica-para-auth-y-fcm'
        second = 'emision-sintetica-para-vertex'
        self.publish(first, 480)
        firebase = FirebaseServices()
        self.addCleanup(firebase_admin.delete_app, firebase.app)
        credential = firebase.app.credential.get_credential()
        self.assertIs(credencial_fcm(firebase), credential)
        self.assertIs(guiones_vertex._credenciales(), credential)

        # Sustituimos el Hub de negocio y su reloj. Las rutas de sesión y sus archivos son los normales.
        hub = Mock()
        hub._candado_mutacion = threading.RLock()
        hub.boveda.leer.return_value = {}
        client = create_app(hub=hub, firebase=firebase).test_client()
        self.assertFalse(client.get('/api/cloud/session', base_url=ORIGIN).json['authenticated'])
        claims = {'uid': 'titular-ficticio', 'email': 'titular@example.test', 'email_verified': True,
                  'auth_time': int(time.time()), 'firebase': {'sign_in_provider': 'google.com'}}
        token_id = 'id-token-de-usuario-ficticio'
        with patch.object(auth, 'verify_id_token', return_value=claims) as verify:
            login = client.post('/api/cloud/login', base_url=ORIGIN, json={'id_token': token_id},
                                headers={'Origin': ORIGIN, 'X-CH-Hub': '1'})
        verify.assert_called_once_with(token_id, check_revoked=True, app=firebase.app)
        self.assertEqual(login.status_code, 200)
        self.assertTrue(login.json['authenticated'])
        self.assertIn('HttpOnly', login.headers['Set-Cookie'])
        with patch.object(auth, 'verify_session_cookie', return_value=claims) as verify_cookie:
            self.assertTrue(client.get('/api/cloud/session', base_url=ORIGIN).json['authenticated'])
        verify_cookie.assert_called_once_with('cookie-ficticia-del-titular', check_revoked=True, app=firebase.app)

        firebase_sender(firebase)('dispositivo-de-ensayo', {'tipo': 'pedido-ficticio'})
        self.publish(second, 600)
        self.assertEqual(guiones_vertex.completar_guiones([{'nombre': 'Muestra ficticia'}], 10), [self.script])
        self.assertEqual(credential.generacion, 2)
        self.assertEqual([(method, url, bearer) for method, url, bearer, _ in self.calls], [
            ('GET', identidad.USERINFO, 'Bearer ' + first), ('POST', COOKIE_URL, 'Bearer ' + first),
            ('POST', FCM_URL, 'Bearer ' + first), ('GET', identidad.USERINFO, 'Bearer ' + second),
            ('POST', VERTEX_URL, 'Bearer ' + second),
        ])
        self.assertEqual(self.calls[1][3], {'idToken': token_id, 'validDuration': 43200})
        self.assertEqual(self.calls[2][3]['message']['token'], 'dispositivo-de-ensayo')
        products = json.loads(self.calls[4][3]['contents'][0]['parts'][0]['text'])['productos']
        self.assertEqual(products, [{'posicion': 0, 'titulo': 'Muestra ficticia'}])
        for path in self.drive.rglob('*'):
            if path.is_file():
                self.assertNotIn(first.encode(), path.read_bytes())
                self.assertNotIn(second.encode(), path.read_bytes())


if __name__ == '__main__':
    unittest.main()
