"""Flask real y su puerta de entrada sobre loopback, Drive y usuarios de ensayo."""
import builtins
import http.client
import io
import json
import os
import socket
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from threading import Thread
from unittest.mock import patch

from werkzeug.serving import make_server

from cloud import ensayo_acceso as ensayo
from cloud.app import Settings, create_app
from cloud.vercel_runtime.wsgi import GatewayOnly

ORIGEN = 'https://cutgc-estudio-1234abcde-juangeminibanana-5511.vercel.app'
PROJECT = 'e-book-21589'
SECRET = 'credencial-de-transporte-ficticia-' * 2
FLAGS = {'CUTGC_ENSAYO_FRIO': '1', 'CUTGC_ENSAYO_ACCESO': '1', 'CUTGC_RUNTIME_GOOGLE_WIF': '1',
         'CORTE_RUNTIME': 'vercel-sandbox', 'CORTE_OWNER_UID': 'ensayo-frio', 'CORTE_MULTI_CREATOR': '0',
         'CORTE_FIREBASE_PROJECT_ID': PROJECT, 'CORTE_FIREBASE_WEB_CONFIG': json.dumps({
             'apiKey': 'synthetic', 'authDomain': 'ensayo.invalid', 'appId': 'synthetic', 'projectId': PROJECT})}


class EnsayoFrio(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, FLAGS))
        self.raiz = Path(self.enterContext(tempfile.TemporaryDirectory()))
        archivo = self.raiz / ensayo.MARCADOR
        archivo.write_bytes(ensayo.CONTENIDO)
        archivo.chmod(0o600)
        (self.raiz / '.corte-runtime.lock').touch(mode=0o600)
        self.hist = self.raiz / '.ensayo-acceso' / 'autenticacion'
        self.hist.mkdir(parents=True)
        for nombre in ('native.sqlite', 'sesiones.sqlite'):
            (self.hist / nombre).write_bytes(b'fixture-sensible-no-es-una-base')
        self.reserva = self.hist.parent / 'google-servicios-v1.reservado'
        self.reserva.write_bytes(b'1\n')
        (self.raiz / 'datos').mkdir()
        self.hub = self.raiz / 'datos/hub.sqlite'
        with closing(sqlite3.connect(self.hub)) as db:
            db.execute('CREATE TABLE sync_ejecuciones(numero INTEGER)')
            db.execute('INSERT INTO sync_ejecuciones VALUES(19)')
            db.commit()
        self.settings = Settings(ORIGEN, SECRET, '', str(self.raiz),
                                 str(Path(__file__).resolve().parents[2] / 'ui/dist'), auth_provider='firebase')
        self.enterContext(patch.dict(os.environ, {'CORTE_DATA_DIR': str(self.raiz)}))

    def test_servidor_real_solo_anonimo_sin_abrir_login_ni_contactar_google(self):
        anterior = {p.name: (p.stat().st_mtime_ns, p.stat().st_size) for p in [*self.hist.iterdir(), self.reserva]}
        archivos_previos_abiertos = []
        def monitor(opener):
            def guarded(path, *args, **kwargs):
                if isinstance(path, (str, bytes, os.PathLike)) and Path(os.fsdecode(path)).is_relative_to(self.hist.parent):
                    archivos_previos_abiertos.append(True)
                    raise AssertionError('Lectura del área persistente de acceso durante el ensayo frío')
                return opener(path, *args, **kwargs)
            return guarded
        for owner in (builtins, io, os):
            self.enterContext(patch.object(owner, 'open', monitor(owner.open)))
        conectar = sqlite3.connect
        socket_connect = socket.socket.connect
        accesos = []
        sentencias = []
        def sqlite_destino(database, *args, **kwargs):
            path = str(database)
            if str(self.raiz) in path:
                self.assertEqual(path, self.hub.as_uri() + '?mode=ro&immutable=1')
                conn = conectar(database, *args, **kwargs)
                conn.set_trace_callback(sentencias.append)
            else:
                self.assertTrue(path.startswith(('/dev/shm/cutgc-identidad-fria-', 'file:///dev/shm/cutgc-identidad-fria-')), path)
                conn = conectar(database, *args, **kwargs)
            accesos.append(path)
            return conn
        bucle = '::1' if os.environ.get('CUTGC_TEST_PUERTO_FRIO') else '127.0.0.1'
        def solo_bucle(sock, direccion):
            self.assertEqual(direccion[0], bucle)
            return socket_connect(sock, direccion)
        providers = [self.enterContext(patch(name, side_effect=AssertionError(name))) for name in (
            'cloud.vercel_runtime.identidad.AccesoDelegado.refresh', 'cloud.vercel_runtime.identidad.principal_verificado',
            'requests.sessions.Session.send', 'firebase_admin.auth.verify_session_cookie', 'firebase_admin.auth.verify_id_token',
            'firebase_admin.auth.create_session_cookie', 'firebase_admin.auth.get_user', 'creatorhub.hub.iniciar_hub')]
        self.enterContext(patch('sqlite3.connect', side_effect=sqlite_destino))
        self.enterContext(patch.object(socket.socket, 'connect', solo_bucle))
        app = create_app(self.settings)
        identidad = Path(app.extensions['corte_native'].path).parent
        self.assertEqual(identidad.parent, Path('/dev/shm'))
        self.assertEqual(identidad.stat().st_mode & 0o777, 0o700)
        self.assertIsNone(app.extensions['corte_push'])
        wrapper = GatewayOnly(app, SECRET.encode(), ORIGEN)
        httpd = make_server(bucle, int(os.getenv('CUTGC_TEST_PUERTO_FRIO', '0')), wrapper)
        thread = Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(httpd.shutdown)
        def request(method, path, gateway=True, **headers):
            if gateway:
                headers['X-Corte-Runtime-Secret'] = SECRET
            with closing(http.client.HTTPConnection(bucle, httpd.server_port, timeout=3)) as c:
                c.request(method, path, headers=headers)
                r = c.getresponse()
                return r.status, r.read(), r.getheader('set-cookie')
        for path in ('/api/health', '/api/cloud/session'):
            self.assertEqual(request('GET', path, False)[:2], (403, b''))
            status, body, cookie = request('GET', path)
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body), {'cloud': True, 'ok': True} if path.endswith('health')
                             else {'authenticated': False, 'cloud': True})
            self.assertIsNone(cookie)
        cred = ensayo.CookieEnsayo(SECRET, ORIGEN).envolver('cookie-google-de-ensayo')
        for method, path, headers in (
                ('GET', '/api/cloud/session', {'Cookie': '__session=' + cred}),
                ('GET', '/api/cloud/session', {'Authorization': 'Bearer abc'}),
                ('GET', '/api/cloud/session?codigo=abc', {}), ('GET', '/api/native/session', {}),
                ('GET', '/', {}), ('POST', '/api/cloud/login', {}), ('POST', '/api/native/auth/start', {}),
                ('POST', '/api/push/test', {}), ('POST', '/api/ia/planes', {})):
            self.assertEqual(request(method, path, **headers)[0], 403, path)
        self.assertEqual(request('HEAD', '/api/cloud/session')[:2], (200, b''))
        for spy in providers:
            spy.assert_not_called()
        self.assertTrue(sentencias and all('FROM sqlite_master' in q for q in sentencias))
        self.assertFalse(archivos_previos_abiertos)
        self.assertTrue(all(str(self.hist.parent) not in a for a in accesos))
        self.assertEqual(anterior, {p.name:(p.stat().st_mtime_ns,p.stat().st_size) for p in [*self.hist.iterdir(),self.reserva]})
        for dbpath in (identidad/'native.sqlite', identidad/'sesiones.sqlite'):
            with closing(conectar(dbpath)) as db:
                tables = db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                self.assertTrue(tables)
                for (table,) in tables:
                    self.assertEqual(db.execute('SELECT COUNT(*) FROM "' + table.replace('"','""') + '"').fetchone()[0], 0)

    def test_carpeta_nueva_en_cada_creacion_y_denegacion_antes_del_drive(self):
        una = ensayo.directorio_autenticacion(self.raiz)
        (una/'fixture').touch()
        dos = ensayo.directorio_autenticacion(self.raiz)
        self.assertNotEqual(una, dos)
        self.assertEqual(list(dos.iterdir()), [])
        with self.assertRaises(ValueError):
            ensayo.directorio_sesiones(self.raiz)
        with patch.dict(os.environ, {'CUTGC_ENSAYO_ACCESO':'0'}), self.assertRaises(ValueError):
            ensayo.activo(self.raiz)
        (self.raiz/'.corte-runtime.lock').unlink()
        with self.assertRaises(OSError):
            ensayo.activo(self.raiz)
        self.assertFalse((self.raiz/'.corte-runtime.lock').exists())
