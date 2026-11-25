import hashlib
import os
import sqlite3
import tempfile
import time
import unittest
from contextlib import ExitStack, closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from cloud import ensayo_acceso as ensayo
from cloud.app import Settings, create_app
from cloud.firebase_service import FirebaseServices, SessionRevocations

ORIGEN = 'https://cutgc-estudio-1234abcde-juangeminibanana-5511.vercel.app'
FLAGS = {'CUTGC_ENSAYO_ACCESO': '1', 'CUTGC_RUNTIME_GOOGLE_WIF': '1'}


class EnsayoAcceso(unittest.TestCase):
    def setUp(self):
        self.recursos = ExitStack()
        self.addCleanup(self.recursos.close)
        self.root = Path(self.recursos.enter_context(tempfile.TemporaryDirectory()))
        self.recursos.enter_context(patch.dict(os.environ, FLAGS))
        self.marker = self.root / ensayo.MARCADOR
        self.marker.write_bytes(ensayo.CONTENIDO)
        self.marker.chmod(0o600)
        (self.root / 'datos').mkdir()
        self.db = self.root / 'datos' / 'hub.sqlite'
        with closing(sqlite3.connect(self.db)) as conn:
            conn.execute('CREATE TABLE sync_ejecuciones (dato TEXT)')
            conn.execute('INSERT INTO sync_ejecuciones VALUES (?)', ('ensayo',))
            conn.commit()
        self.settings = Settings(
            ORIGEN,
            'clave-local-de-prueba-' * 3,
            '',
            str(self.root),
            str(Path(__file__).resolve().parents[2] / 'ui/dist'),
            auth_provider='firebase',
        )
        self.proveedor = object.__new__(FirebaseServices)
        self.proveedor.web_config = {'authDomain': 'ensayo.example.test'}
        self.proveedor.app = Mock()
        self.proveedor.auth = Mock()
        self.proveedor.owner_uid = 'ensayo'
        self.proveedor.owner_email = 'qa@example.test'
        self.proveedor.multicreator = True
        self.claims = {
            'uid': 'ensayo',
            'sub': 'ensayo',
            'email': 'qa@example.test',
            'email_verified': True,
            'auth_time': int(time.time()),
            'exp': int(time.time()) + 3600,
            'firebase': {'sign_in_provider': 'google.com'},
        }

    def test_rechaza_directorio_o_modo_equivocados_antes_de_abrir_hub(self):
        for origin in (
            'https://cutgc-estudio.vercel.app',
            'https://ejemplo.vercel.app',
            ORIGEN + '/',
            ORIGEN + ':443',
        ):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                ensayo.comprobar_origen(origin)
        with patch.dict(os.environ, {'CUTGC_RUNTIME_GOOGLE_WIF': '0'}), self.assertRaises(ValueError):
            ensayo.activo(self.root)
        with patch.dict(os.environ, {'CUTGC_ENSAYO_ACCESO': '0'}), self.assertRaises(ValueError):
            ensayo.activo(self.root)
        self.marker.chmod(0o644)
        with self.assertRaises(ValueError):
            create_app(self.settings, firebase=self.proveedor)
        self.marker.chmod(0o600)
        self.marker.rename(self.root / 'otro-marcador')
        self.marker.symlink_to('otro-marcador')
        with self.assertRaises(ValueError):
            create_app(self.settings, firebase=self.proveedor)
        self.assertFalse((self.root / '.ensayo-acceso').exists())

    def test_rechaza_copia_incompleta_y_archivos_de_sesion_enlazados(self):
        self.db.unlink()
        with self.assertRaises(ValueError):
            create_app(self.settings, firebase=self.proveedor)
        self.assertFalse((self.root / '.ensayo-acceso').exists())
        carpeta = ensayo.directorio_autenticacion(self.root)
        ajeno = self.root / 'base-ajena'
        ajeno.write_bytes(b'sin cambios')
        for nombre, tipo in (('native.sqlite', 'symbolic'), ('sesiones.sqlite-wal', 'hard')):
            destino = carpeta / nombre
            if tipo == 'symbolic':
                destino.symlink_to(ajeno)
            else:
                os.link(ajeno, destino)
            with self.assertRaises(ValueError):
                ensayo.directorio_autenticacion(self.root)
            destino.unlink()
        self.assertEqual(ajeno.read_bytes(), b'sin cambios')

    def test_acceso_web_y_nativo_sin_trabajadores_ni_negocio(self):
        for nombre in (
            # CreatorSpaces captures its hub factory when the module is imported.
            'cloud.creator_spaces.CreatorSpaces',
            'creatorhub.hub.iniciar_hub',
            'cloud.push_service.PushService',
            'cloud.ia_planes.install_ia_routes',
            'cloud.chat_contenido.install_chat',
            'cloud.ia_rutina.install_rutina',
            'cloud.discovery_connection.install_connection',
            'cloud.community_routes.install_community',
        ):
            self.recursos.enter_context(patch(nombre, side_effect=AssertionError(nombre)))
        with self.db.open('rb') as base:
            previo = hashlib.file_digest(base, 'sha256').hexdigest()
        self.proveedor.revocations = SessionRevocations(
            str(ensayo.directorio_autenticacion(self.root) / 'sesiones.sqlite')
        )
        self.proveedor.auth.verify_id_token.return_value = self.claims
        self.proveedor.auth.create_session_cookie.return_value = '__credencial_sintetica_de_firebase__'
        self.proveedor.auth.verify_session_cookie.return_value = self.claims
        self.proveedor.auth.get_user.return_value = SimpleNamespace(
            disabled=False,
            email_verified=True,
            email='qa@example.test',
            tokens_valid_after_timestamp=0,
            provider_data=[SimpleNamespace(provider_id='google.com')],
        )
        app = create_app(self.settings, firebase=self.proveedor)
        self.assertIsNone(app.extensions['corte_hub'])
        self.assertIsNone(app.extensions['corte_push'])
        self.assertIsNone(app.extensions['creator_spaces'])
        client = app.test_client(use_cookies=False)

        def get(url, **headers):
            return client.get(url, base_url=ORIGEN, headers=headers)

        def post(url, data, **headers):
            return client.post(
                url, json=data, base_url=ORIGEN, headers={'Origin': ORIGEN, 'X-CH-Hub': '1', **headers}
            )

        def sesion(cookie):
            return get('/api/cloud/session', Cookie='__session=' + cookie).json

        body = {'id_token': 'synthetic.claims.firma-de-ensayo'}
        self.assertEqual(get('/api/health').status_code, 200)
        self.assertFalse(sesion('__credencial_sintetica_de_firebase__')['authenticated'])
        self.assertEqual(post('/api/cloud/login', body, Origin='https://otro.example').status_code, 403)
        login = post('/api/cloud/login', body)
        self.assertEqual(login.status_code, 200)
        cabecera = login.headers['Set-Cookie']
        self.assertIn('HttpOnly', cabecera)
        self.assertIn('Secure;', cabecera)
        self.assertIn('SameSite=Lax', cabecera)
        self.assertNotIn('__credencial_sintetica_de_firebase__', cabecera)
        cookie = cabecera.split(';', 1)[0].split('=', 1)[1]
        self.assertTrue(sesion(cookie)['authenticated'])
        self.assertIn('owner_scope', sesion(cookie))
        for path in (
            '/api/publicaciones/shop/publicar',
            '/api/sync',
            '/api/cloud/storage/backup',
            '/api/native/push',
            '/api/ia/rutina',
            '/api/cloud/import',
            '/api/local/ops',
            '/api/datos/borrar',
        ):
            self.assertEqual(
                post(path, {}, Cookie='__session=' + cookie).json['error']['codigo'],
                'solo_ensayo_acceso',
                path,
            )
        for path in (
            '/api/snapshot',
            '/api/events',
            '/img/archivo',
            '/oauth/shop',
            '/oauth/tiktok',
            '/api/health/',
        ):
            self.assertEqual(get(path).status_code, 403, path)
        grant = post('/api/native/auth/google', {**body, 'device_name': 'Equipo de ensayo'}).json
        bearer = {'Authorization': 'Bearer ' + grant['token']}
        self.assertTrue(get('/api/native/session', **bearer).json['authenticated'])
        self.assertEqual(post('/api/native/devices/self/revoke', {}, **bearer).json, {'revoked': True})
        self.assertEqual(get('/api/native/session', **bearer).status_code, 401)
        self.assertEqual(post('/api/cloud/logout', {}, Cookie='__session=' + cookie).status_code, 200)
        self.assertFalse(sesion(cookie)['authenticated'])
        with self.db.open('rb') as f:
            self.assertEqual(hashlib.file_digest(f, 'sha256').hexdigest(), previo)
        self.assertEqual({p.name for p in (self.root / 'datos').iterdir()}, {'hub.sqlite'})
        self.assertEqual({p.name for p in self.root.iterdir()}, {ensayo.MARCADOR, 'datos', '.ensayo-acceso'})
