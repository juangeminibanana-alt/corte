from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import os
import logging
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hub'))
from cloud.creator_spaces import CreatorSpaces
from creatorhub.errores import ErrorDominio


class CreatorSpaceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.owner = Mock()
        self.opened = []

    def registry(self, **kwargs):
        def start(options):
            assert options.nube and options.sin_lan and options.modo == 'real'
            folder = Path(options.raiz_datos)
            self.assertEqual(folder.name, options.espacio_nube)
            self.assertEqual(folder.parent, self.root / 'creadores')
            db = folder / 'datos' / 'hub.sqlite'
            db.parent.mkdir(exist_ok=True)
            with closing(sqlite3.connect(db)) as con:
                con.execute('CREATE TABLE IF NOT EXISTS agenda_publicaciones_shop(estado TEXT)')
                con.commit()
            hub = Mock()
            self.opened.append((folder.name, hub))
            return hub
        spaces = CreatorSpaces(str(self.root), self.owner, 'ui', factory=start, **kwargs)
        self.addCleanup(spaces.close)
        return spaces

    def test_owner_is_not_migrated_and_concurrent_requests_open_once(self):
        spaces = self.registry()
        self.assertIs(spaces.for_uid('owner-id', is_owner=True), self.owner)
        self.assertFalse((self.root / 'creadores').exists())
        with ThreadPoolExecutor(max_workers=10) as pool:
            hubs = list(pool.map(spaces.for_uid, ['first-user'] * 35))
        self.assertTrue(all(hub is hubs[0] for hub in hubs))
        self.assertEqual(len(self.opened), 1)
        second = spaces.for_uid('second-user')
        self.assertIsNot(second, hubs[0])
        self.assertNotIn('first-user', str(list((self.root / 'creadores').iterdir())))
        with self.assertRaises(ValueError):
            spaces.for_key('../owner')
        with self.assertRaises(ErrorDominio) as unknown:
            spaces.for_key(spaces.key_for('never-authorized'))
        self.assertEqual(unknown.exception.http,404)
        self.assertEqual(len(self.opened), 2)
        spaces.close()
        for _, hub in self.opened:
            hub.detener.assert_called_once()
        self.owner.detener.assert_not_called()

    def test_eviction_honors_leases_and_jobs_survive_restart(self):
        spaces = self.registry(max_active=1)
        with spaces.lease_uid('first') as first:
            with self.assertRaises(ErrorDominio) as busy:
                spaces.for_uid('second')
            self.assertEqual(busy.exception.http,503)
            self.assertIs(spaces.for_key(spaces.key_for('first')), first)
        spaces.for_uid('second')
        first.detener.assert_called_once()
        key = spaces.key_for('second')
        db = self.root / 'creadores' / key / 'datos' / 'hub.sqlite'
        with closing(sqlite3.connect(db)) as con:
            con.execute("INSERT INTO agenda_publicaciones_shop VALUES ('programada')")
            con.commit()
        with self.assertRaises(ErrorDominio):
            spaces.for_uid('third')
        spaces.close()
        restarted = self.registry(max_active=1)
        restarted.resume()
        self.assertEqual([item[0] for item in self.opened], [spaces.key_for('first'), key, key])
        with restarted.lease(key) as second:
            self.assertIs(second, self.opened[-1][1])

    def test_unreadable_guest_db_does_not_stop_other_creators_or_owner(self):
        spaces = self.registry()
        spaces.for_uid('broken')
        spaces.for_uid('intact')
        key = spaces.key_for('broken')
        spaces.close()
        (self.root / 'creadores' / key / 'datos' / 'hub.sqlite').write_bytes(b'invalid-test-content')
        restarted = self.registry()
        with self.assertLogs('cloud.creator_spaces', level='WARNING'):
            restarted.resume()
        self.assertIs(restarted.for_key('owner'), self.owner)
        with restarted.lease_uid('intact'):
            pass

    def test_real_cloud_hubs_have_separate_databases_and_vault_keys_without_listeners(self):
        from creatorhub.hub import Hub
        from creatorhub.registro import FormatterLimpio
        env={'CORTE_PUBLIC_URL':'https://example.org','CORTE_ENCRYPTION_KEY':'A'*48}
        spaces = CreatorSpaces(str(self.root), self.owner, 'ui')
        with patch.dict(os.environ,env), patch.object(Hub,'_arrancar_en_fondo'), patch.object(
                Hub,'iniciar_servidor',side_effect=AssertionError('unexpected listening socket')):
            try:
                a = spaces.for_uid('a')
                b = spaces.for_uid('b')
                self.assertIsNone(a.lan)
                self.assertIsNone(a.servidor)
                self.assertNotEqual(a.rutas.db, b.rutas.db)
                self.assertNotEqual(a.rutas.cache_img, b.rutas.cache_img)
                self.assertNotEqual(a.rutas.secretos, b.rutas.secretos)
                for vault in (a.boveda,a.display.boveda,a.conexion_publicacion.boveda):
                    vault.mutar(lambda row: row.update(access_token='synthetic-access-token'))
                for vault in (b.boveda,b.display.boveda,b.conexion_publicacion.boveda):
                    self.assertFalse(vault.leer().get('access_token'))
                record = logging.LogRecord('test', logging.INFO, __file__, 1, 'value %s',
                                           ('synthetic-access-token',), None)
                self.assertNotIn('synthetic-access-token', FormatterLimpio().format(record))
                source = Path(a.boveda.ruta)
                other = Path(b.boveda.ruta)
                shutil.copyfile(source,other)
                with self.assertRaises(RuntimeError):
                    b.boveda._leer_sobre(str(other))
            finally:
                spaces.close()
