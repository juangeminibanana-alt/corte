import os
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from cloud.firebase_service import FirebaseAccessError, FirebaseServices


def google(uid, email):
    return {'uid': uid, 'sub': uid, 'email': email, 'email_verified': True,
            'firebase': {'sign_in_provider': 'google.com'}, 'auth_time': int(time.time())}


class MulticreatorFirebaseTests(unittest.TestCase):
    def setUp(self):
        self.owner = google('original', 'original@example.com')
        self.creator = google('new-creator', 'new@example.com')
        self.service = object.__new__(FirebaseServices)
        self.service.owner_uid = self.owner['uid']
        self.service.owner_email = self.owner['email']
        self.service.multicreator = True
        self.service.auth = Mock()
        self.service.app = Mock()
        self.service.storage = Mock()
        self.service.revocations = Mock()
        self.service.revocations.revoked.return_value = False

    def test_public_sign_in_never_grants_the_historical_workspace_by_email(self):
        self.assertTrue(self.service.is_original_owner(self.owner))
        for claims in (self.creator, google('other-user', self.owner['email'])):
            with self.subTest(uid=claims['uid']):
                self.assertTrue(self.service.allowed(claims))
                self.assertFalse(self.service.is_original_owner(claims))
                self.service.auth.verify_id_token.return_value = claims
                self.service.auth.verify_session_cookie.return_value = claims
                self.assertEqual(self.service.verify_recent_google('test-id-token'), claims)
                self.assertEqual(self.service.verify_session('test-cookie'), claims)

    def test_single_creator_preserves_verified_owner_and_rejects_other_google_accounts(self):
        self.service.multicreator = False
        self.assertTrue(self.service.allowed(self.owner))
        self.assertFalse(self.service.allowed(self.creator))
        self.service.owner_uid = ''
        self.assertTrue(self.service.allowed(self.owner))
        self.service.owner_email = ''
        self.assertFalse(self.service.allowed(self.owner))

    def test_public_sign_in_requires_an_explicit_original_uid(self):
        self.service.owner_uid = ''
        self.assertFalse(self.service.is_original_owner(self.owner))
        self.assertFalse(self.service.allowed(self.creator))
        with tempfile.TemporaryDirectory() as directory, patch.dict(
                sys.modules, {'firebase_admin': Mock()}), patch.dict(os.environ, {
                    'CORTE_DATA_DIR': directory, 'CORTE_OWNER_EMAIL': self.owner['email'],
                    'CORTE_OWNER_UID': '', 'CORTE_MULTI_CREATOR': '1'}):
            with self.assertRaisesRegex(ValueError, 'CORTE_OWNER_UID'):
                FirebaseServices()
            with patch.dict(os.environ, {'CORTE_OWNER_UID': '../unsafe'}):
                with self.assertRaisesRegex(ValueError, 'UID'):
                    FirebaseServices()
            with patch.dict(os.environ, {'CORTE_MULTI_CREATOR': 'yes'}):
                with self.assertRaisesRegex(ValueError, 'CORTE_MULTI_CREATOR'):
                    FirebaseServices()

    def test_malformed_uid_or_unverified_google_identity_is_rejected_at_storage(self):
        changes = ({'uid': '../original', 'sub': '../original'}, {'sub': 'mismatched'},
                   {'uid': None}, {'email': None}, {'email_verified': 1}, {'email': ' '},
                   {'firebase': None}, {'firebase': {'sign_in_provider': 'password'}})
        for change in changes:
            with self.subTest(change=change):
                claims = {**self.creator, **change}
                self.assertFalse(self.service.allowed(claims))
                with self.assertRaises(FirebaseAccessError):
                    self.service.list_backups(claims)
        self.service.storage.bucket.assert_not_called()

    def test_backups_cannot_restore_a_different_creators_identifier(self):
        bucket = self.service.storage.bucket.return_value
        owner_backup = self.service.backup(self.owner, {'planes': []})
        identifier = owner_backup['id']
        bucket.blob.assert_called_with(f'users/original/corte/backups/{identifier}.json')
        bucket.blob.return_value.reload.side_effect = FileNotFoundError
        with self.assertRaises(FileNotFoundError):
            self.service.restore(self.creator, identifier)
        bucket.blob.assert_called_with(f'users/new-creator/corte/backups/{identifier}.json')
        bucket.blob.return_value.download_as_bytes.assert_not_called()
        bucket.list_blobs.return_value = []
        self.service.list_backups(self.creator)
        self.assertEqual(bucket.list_blobs.call_args.kwargs['prefix'], 'users/new-creator/corte/backups/')

    def test_identical_image_paths_are_stored_under_distinct_creator_uids(self):
        bucket = self.service.storage.bucket.return_value
        bucket.blob.return_value.exists.return_value = False
        image = 'p/12/123_1234abcd_sm.webp'
        with tempfile.NamedTemporaryFile() as file:
            for claims in (self.owner, self.creator):
                self.service.store_image(claims, image, file.name)
                bucket.blob.assert_called_with(f'users/{claims["uid"]}/corte/images/{image}')


if __name__ == '__main__':
    unittest.main()
