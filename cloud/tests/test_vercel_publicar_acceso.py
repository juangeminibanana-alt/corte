import datetime
import json
from pathlib import Path
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor

from cloud.vercel_runtime import publicar_acceso as publicar


class CredencialEfimeraTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.folder = Path(tmp) / 'private'
        self.deadline = int(time.time()) + 550
        self.file = self.folder / 'access.json'

    def data(self, seconds=0, account=publicar.ACCOUNT):
        exp = datetime.datetime.fromtimestamp(self.deadline + seconds, datetime.timezone.utc)
        return json.dumps({'token': 'token-delegado-sintetico' + str(seconds),
                           'expiry': exp.isoformat().replace('+00:00', 'Z'),
                           'service_account': account}).encode()

    def test_concurrent_renewals_leave_the_latest_expiry_without_tokens_in_other_files(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda seconds: publicar.install(self.folder, self.data(seconds)), [10, -10, 20, 0]))
        original = self.file.read_bytes()
        self.assertEqual(original, self.data(20))
        self.assertEqual(publicar.install(self.folder, self.data(-5)), self.deadline + 20)
        self.assertEqual(self.file.read_bytes(), original)
        self.assertEqual(list(self.folder.iterdir()), [self.file])
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.folder.stat().st_mode & 0o777, 0o700)

    def test_invalid_input_is_rejected_and_previous_file_is_preserved(self):
        original = self.data()
        publicar.install(self.folder, original)
        invalid = [self.data(-800), self.data(900), self.data(account='otra@ejemplo.test'), b'x'*(publicar.LIMIT+1),
                   b'{}', self.data().replace(b'token-delegado', b'token con espacios')]
        for item in invalid:
            with self.subTest(), self.assertRaises((ValueError, KeyError)):
                publicar.install(self.folder, item)
            self.assertEqual(self.file.read_bytes(), original)

    def test_refuses_symlinks_hardlinks_and_broad_permissions(self):
        public = self.folder.parent / 'ajeno'
        public.write_bytes(self.data(15))
        self.folder.mkdir(mode=0o700)
        self.file.symlink_to(public)
        with self.assertRaises(OSError):
            publicar.install(self.folder, self.data())
        self.file.unlink()
        self.file.hardlink_to(public)
        with self.assertRaises(ValueError):
            publicar.install(self.folder, self.data())
        self.file.unlink()
        self.folder.chmod(0o755)
        with self.assertRaises(ValueError):
            publicar.install(self.folder, self.data())
        self.assertEqual(public.read_bytes(), self.data(15))


if __name__ == '__main__':
    unittest.main()
