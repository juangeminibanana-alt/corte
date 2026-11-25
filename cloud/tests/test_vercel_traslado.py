from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from cloud.vercel_runtime import traslado as mover
from cloud.vercel_runtime.storage import acquire


class TrasladoTests(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.base = Path(t.name)
        self.origen = self.base / 'viejo'
        self.dest = self.base / 'nuevo'
        self.dest.mkdir()
        self.zip = self.base / 'datos.zip'
        (self.origen / 'datos').mkdir(parents=True)
        self.db = self.origen / 'datos/hub.sqlite'
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute('CREATE TABLE sync_ejecuciones(id INT)')
            db.execute('INSERT INTO sync_ejecuciones VALUES (9)')
        (self.origen / 'boveda.cifrada').write_bytes(b'contenido sintetico')
        (self.origen / 'vacio').mkdir()

    def test_export_verify_and_restore_preserve_contents(self):
        self.assertEqual(mover.exportar(self.origen, self.zip), 2)
        self.assertEqual(mover.verificar(self.zip), 2)
        self.assertEqual(mover.restaurar(self.zip, self.dest), 2)
        with closing(sqlite3.connect(self.dest / 'datos/hub.sqlite')) as db:
            self.assertEqual(db.execute('SELECT id FROM sync_ejecuciones').fetchall(), [(9,)])
        self.assertEqual((self.dest / 'boveda.cifrada').read_bytes(), b'contenido sintetico')
        self.assertTrue((self.dest / 'vacio').is_dir())
        self.assertFalse((self.dest / mover.MARCA).exists())
        self.assertEqual(self.zip.stat().st_mode & 0o077, 0)
        self.assertEqual((self.dest / 'boveda.cifrada').stat().st_mode & 0o077, 0)
        with self.assertRaisesRegex(ValueError, 'datos'):
            mover.restaurar(self.zip, self.dest)
        with self.assertRaises(ValueError):
            mover.exportar(self.origen, self.zip)

    def test_live_wal_checked_and_copied_without_touching_source(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('INSERT INTO sync_ejecuciones VALUES (14)')
            db.commit()
            wal = self.db.with_suffix('.sqlite-wal')
            original = wal.read_bytes()
            mover.exportar(self.origen, self.zip)
            mover.restaurar(self.zip, self.dest)
            self.assertEqual(wal.read_bytes(), original)
        with closing(sqlite3.connect(self.dest / 'datos/hub.sqlite')) as actual:
            self.assertEqual(actual.execute('SELECT sum(id) FROM sync_ejecuciones').fetchone(), (23,))

    def test_corrupt_primary_and_incomplete_secondary_reject_before_publication(self):
        for name in ('datos/hub.sqlite', 'native.sqlite'):
            with self.subTest(name=name):
                file = self.origen / name
                original = file.read_bytes() if file.exists() else None
                file.write_bytes(b'datos incompletos')
                archive = self.base / (file.name + '.zip')
                mover.exportar(self.origen, archive)
                with self.assertRaisesRegex(ValueError, 'cabecera'):
                    mover.verificar(archive)
                with self.assertRaisesRegex(ValueError, 'cabecera'):
                    mover.restaurar(archive, self.dest)
                self.assertEqual({p.name for p in self.dest.iterdir()}, {mover.LOCK_FILE})
                if original is None:
                    file.unlink()
                else:
                    file.write_bytes(original)

    def test_interruption_recovers_verified_stage_without_second_copy(self):
        mover.exportar(self.origen, self.zip)
        real = mover.publicar_raiz
        def interrupted(source, target):
            if source.name == 'datos':
                raise InterruptedError()
            real(source, target)
        with patch.object(mover, 'publicar_raiz', interrupted), self.assertRaises(InterruptedError):
            mover.restaurar(self.zip, self.dest)
        self.assertTrue((self.dest / mover.MARCA).is_file())
        self.assertTrue((self.dest / 'boveda.cifrada').is_file())
        with patch.object(mover, 'extraer', side_effect=AssertionError('no hay que duplicar el stage')):
            self.assertEqual(mover.restaurar(self.zip, self.dest), 2)

    def test_conflicting_entry_during_recovery_is_preserved(self):
        mover.exportar(self.origen, self.zip)
        with patch.object(mover, 'publicar_raiz', side_effect=InterruptedError()), self.assertRaises(InterruptedError):
            mover.restaurar(self.zip, self.dest)
        (self.dest / 'boveda.cifrada').write_bytes(b'archivo del usuario')
        with self.assertRaisesRegex(ValueError, 'conserva'):
            mover.restaurar(self.zip, self.dest)
        self.assertEqual((self.dest / 'boveda.cifrada').read_bytes(), b'archivo del usuario')
        self.assertFalse((self.dest / 'datos').exists())
        # La primitiva de publicación tampoco permite reemplazo en caso de carrera.
        with self.assertRaises(FileExistsError):
            mover.publicar_raiz(self.origen / 'boveda.cifrada', self.dest / 'boveda.cifrada')
        self.assertEqual((self.dest / 'boveda.cifrada').read_bytes(), b'archivo del usuario')

    def test_partial_marker_empty_target_and_live_owner_lock(self):
        import os
        mover.exportar(self.origen, self.zip)
        marker = self.dest / mover.MARCA
        marker.write_bytes(mover.suma(self.zip)[:8].encode())
        fd = acquire(self.dest)
        try:
            with self.assertRaises(BlockingIOError):
                mover.restaurar(self.zip, self.dest)
        finally:
            os.close(fd)
        self.assertEqual(mover.restaurar(self.zip, self.dest), 2)

    def test_manifest_mismatch_or_unexpected_symlink_preserves_outside(self):
        mover.exportar(self.origen, self.zip)
        compromised = self.base / 'no-coincide.zip'
        with ZipFile(self.zip) as z, ZipFile(compromised, 'w') as alt:
            for name in z.namelist():
                data = z.read(name)
                if name == 'manifest.json':
                    m = json.loads(data)
                    m['archivos']['boveda.cifrada'] = hashlib.sha256(b'otro').hexdigest()
                    data = json.dumps(m).encode()
                alt.writestr(name, data)
        with self.assertRaisesRegex(ValueError, 'huella'):
            mover.restaurar(compromised, self.dest)
        (self.dest / mover.MARCA).symlink_to(self.origen / 'boveda.cifrada')
        with self.assertRaisesRegex(ValueError, 'marcador'):
            mover.restaurar(self.zip, self.dest)
        self.assertEqual((self.origen / 'boveda.cifrada').read_bytes(), b'contenido sintetico')


if __name__ == '__main__':
    unittest.main()
