import concurrent.futures
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from cloud.firebase_service import FirebaseAccessError, FirebaseServices
from cloud.private_files import PrivateFiles
from cloud.vercel_runtime.archivos import export_bucket, import_files, save_manifest


class PrivateDriveTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name)
        self.drive = PrivateFiles(self.path / 'archivos-privados')
        self.service = object.__new__(FirebaseServices)
        self.service.private_files = self.drive
        self.service.multicreator = True
        self.service.owner_uid = 'propietario'
        self.service.owner_email = ''
        self.service.storage = Mock()
        self.claims = {'uid': 'propietario', 'email': 'owner@example.test', 'email_verified': True,
                       'firebase': {'sign_in_provider': 'google.com'}}
        self.other = dict(self.claims, uid='otra')
        self.key = 'users/propietario/corte/backups/8000000000-' + 'a' * 32 + '.json'
        self.img = 'users/propietario/corte/images/p/12/123_1234abcd_sm.webp'

    def test_persistent_backup_image_namespace_and_authorization(self):
        values = {'version': 1, 'planes': [{'título': 'Ensayo'}]}
        entry = self.service.backup(self.claims, values)
        self.assertEqual(self.service.list_backups(self.claims), [entry])
        self.assertEqual(self.service.list_backups(self.other), [])
        self.service.private_files = PrivateFiles(self.drive.root)
        self.assertEqual(self.service.restore(self.claims, entry['id']), values)
        with self.assertRaises(FileNotFoundError):
            self.service.restore(self.other, entry['id'])
        with self.assertRaises(FirebaseAccessError):
            self.service.list_backups(dict(self.claims, email_verified=False))
        image = self.path / 'cache.webp'
        image.write_bytes(b'original')
        self.service.store_image(self.claims, self.img.split('/images/')[1], str(image))
        image.write_bytes(b'posterior')
        self.service.store_image(self.claims, self.img.split('/images/')[1], str(image))
        self.assertEqual(self.drive.read(self.img), b'original')
        self.service.storage.bucket.assert_not_called()

    def test_route_login_backup_list_restore_and_reopen(self):
        from cloud.app import Settings, create_app
        self.service.multicreator = False
        self.service.web_config = {'projectId': 'test', 'authDomain': 'auth.example.test'}
        self.service.create_session = Mock(return_value='test-sesion-local')
        self.service.verify_session = Mock(return_value=self.claims)
        hub = Mock()
        hub.local.exportar.return_value = {'formato': 'corte-local', 'version': 1, 'planes': []}
        hub.local.importar.return_value = {'ok': True}
        settings = Settings('https://cutgc.example', 'test-secret-' * 4, '', str(self.path), str(self.path),
                            auth_provider='firebase')
        client = create_app(settings, hub, self.service).test_client()
        self.assertEqual(client.get('/api/cloud/storage', base_url=settings.public_url).status_code, 401)
        args = {'headers': {'Origin': settings.public_url, 'X-CH-Hub': '1'}, 'base_url': settings.public_url}
        self.assertEqual(client.post('/api/cloud/login', json={'id_token': 'test-id-token-private-files'}, **args).status_code, 200)
        saved = client.post('/api/cloud/storage/backup', json={}, **args)
        self.assertEqual(saved.status_code, 201, saved.json)
        self.assertEqual(client.get('/api/cloud/storage', base_url=settings.public_url).json,
                         {'enabled': True, 'backups': [saved.json]})
        self.service.private_files = PrivateFiles(self.drive.root)
        restored = client.post('/api/cloud/storage/restore', json={'id': saved.json['id']}, **args)
        self.assertEqual(restored.json, {'ok': True})
        hub.local.importar.assert_called_once_with(hub.local.exportar.return_value)

    def test_atomic_competing_writes(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda i: self.drive.put(self.key, b'{}'), range(12)))
        self.assertEqual(results.count(True), 1)
        self.assertEqual(self.drive.read(self.key), b'{}')
        with self.assertRaises(ValueError):
            self.drive.put(self.key, b'{"distinto":true}')
        self.assertEqual(len(list(self.drive.path(self.key).parent.iterdir())), 1)

    def test_read_only_legacy_export_and_repeatable_checked_import(self):
        bucket = Mock()
        backup = Mock(name='copia')
        backup.name, backup.size, backup.generation = self.key, 2, '130'
        backup.download_as_bytes.return_value = b'{}'
        image = Mock()
        image.name, image.size, image.generation = self.img, 3, '128'
        image.download_as_bytes.return_value = b'PNG'
        bucket.list_blobs.return_value = [image, backup]
        bundle = self.path / 'exportacion'
        self.assertEqual(export_bucket(bucket, ['propietario'], bundle), 2)
        backup.download_as_bytes.assert_called_once_with(if_generation_match='130', timeout=60)
        self.assertEqual(import_files(bundle, self.drive, apply=False), (2, 2))
        self.assertFalse(self.drive.root.exists())
        self.assertEqual(import_files(bundle, self.drive, apply=True), (2, 2))
        self.assertEqual(import_files(bundle, self.drive, apply=True), (2, 0))
        self.assertEqual(self.service.restore(self.claims, Path(self.key).stem), {})
        self.assertEqual(self.drive.read(self.img), b'PNG')
        self.assertEqual(save_manifest(bundle), 2)

    def test_detects_tampering_conflict_and_links_before_copying(self):
        bundle = self.path / 'copias'
        bundle.mkdir()
        src = PrivateFiles(bundle / 'objetos')
        src.put(self.key, b'{}')
        src.put(self.img, b'ABC')
        save_manifest(bundle)
        self.drive.put(self.img, b'XYZ')
        with self.assertRaisesRegex(ValueError, 'otro contenido'):
            import_files(bundle, self.drive, apply=True)
        self.assertFalse(self.drive.path(self.key).exists())
        self.assertEqual(self.drive.read(self.img), b'XYZ')
        src.path(self.key).write_bytes(b'{"extra":42}')
        with self.assertRaisesRegex(ValueError, 'manifiesto'):
            import_files(bundle, self.drive, apply=True)
        outside = self.path / 'fuera'
        outside.mkdir()
        self.drive.path(self.img).parent.rename(self.path / 'respaldo-para-prueba')
        self.drive.path(self.img).parent.symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'enlace'):
            self.drive.read(self.img)
        self.assertEqual(list(outside.iterdir()), [])

    def test_real_runtime_selector_uses_only_local_files(self):
        import sys
        module = Mock()
        module.get_app.return_value.project_id = 'ensayo'
        config = {k: 'ensayo' for k in ('apiKey', 'authDomain', 'projectId', 'appId')}
        with patch.dict(sys.modules, firebase_admin=module), patch.dict(os.environ, {
                'CORTE_DATA_DIR': str(self.path), 'CORTE_RUNTIME': 'vercel-sandbox', 'CORTE_OWNER_UID': 'propietario',
                'CORTE_FIREBASE_WEB_CONFIG': json.dumps(config)}):
            service = FirebaseServices()
            self.assertEqual(service.private_files.root, self.drive.root)
            saved = service.backup(self.claims, {'planes': []})
            self.assertEqual(service.restore(self.claims, saved['id']), {'planes': []})
            self.assertFalse(module.storage.bucket.called)


if __name__ == '__main__':
    unittest.main()
