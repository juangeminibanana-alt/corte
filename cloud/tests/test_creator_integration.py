import copy
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from cloud.creator_integration import CreatorIntegrations, operator_credentials_route
from creatorhub.boveda import BovedaDpapi


def space(key='a' * 64):
    return SimpleNamespace(
        op=SimpleNamespace(espacio_nube=key), _candado_mutacion=threading.RLock(), boveda=BovedaDpapi(None),
        display=SimpleNamespace(boveda=BovedaDpapi(None)), conexion_publicacion=SimpleNamespace(boveda=BovedaDpapi(None)))


def manifest():
    return {'environment': 'production', 'approved_for_external_creators': True,
            'apps': {'shop': {'app_key': 'testshop', 'app_secret': 's' * 24},
                     'display': {'client_key': 'testdisplay', 'client_secret': 'd' * 24},
                     'publication': {'app_key': 'testpublication', 'app_secret': 'p' * 24}}}


class CreatorIntegrationTests(unittest.TestCase):
    def test_fresh_grants_are_separate_and_retries_preserve_tokens(self):
        config = manifest()
        config['apps']['display']['video_manage'] = True
        registrations = CreatorIntegrations(config)
        first, second = space(), space('b' * 64)
        status = registrations.prepare(first)
        self.assertEqual(status, dict(pedidos=True, metricas=True, publicaciones=True, gestion_videos=True))
        self.assertEqual(first.conexion_publicacion.boveda.leer()['app_key'], 'testpublication')
        first.boveda.mutar(lambda d: d.update(access_token='grant-for-first', open_id='first-identity'))
        saved = first.boveda.leer()
        self.assertEqual(registrations.prepare(first), status)
        self.assertEqual(first.boveda.leer(), saved)
        self.assertEqual(registrations.prepare(second), status)
        self.assertNotIn('access_token', second.boveda.leer())
        self.assertNotIn('open_id', second.boveda.leer())
        self.assertNotIn('grant-for-first', json.dumps(status))

    def test_owner_never_receives_registered_apps(self):
        for key in (None, 'owner', '', '../../owner'):
            with self.subTest(key=key):
                original = space(key)
                with self.assertRaises(ValueError):
                    CreatorIntegrations(manifest()).prepare(original)
                self.assertNotIn('app_key', original.boveda.leer())

    def test_unconfigured_apps_and_conflicting_existing_grants(self):
        h = space()
        self.assertFalse(any(CreatorIntegrations().prepare(h).values()))
        cfg = manifest()
        del cfg['apps']['shop']
        self.assertEqual(CreatorIntegrations(cfg).prepare(h),
                         dict(pedidos=False, metricas=True, publicaciones=False, gestion_videos=False))
        h.boveda.mutar(lambda d: d.update(app_key='oldapp', access_token='unaffected'))
        before = h.boveda.leer()
        s = CreatorIntegrations(manifest()).prepare(h)
        self.assertFalse(s['pedidos'])
        self.assertEqual(h.boveda.leer(), before)
        self.assertNotIn('app_key', h.conexion_publicacion.boveda.leer())

    def test_rejects_tokens_owner_ids_unapproved_and_duplicate_shop_app(self):
        base = manifest()
        for field in ('access_token', 'refresh_token', 'open_id', 'username', 'user_type'):
            cfg = copy.deepcopy(base)
            cfg['apps']['shop'][field] = 'should-never-be-copied'
            with self.subTest(field=field), self.assertRaises(ValueError):
                CreatorIntegrations(cfg)
        for field, value in [('environment', 'sandbox'), ('approved_for_external_creators', False)]:
            cfg = {**base, field: value}
            with self.assertRaises(ValueError):
                CreatorIntegrations(cfg)
        cfg = copy.deepcopy(base)
        cfg['apps']['publication']['app_key'] = cfg['apps']['shop']['app_key']
        with self.assertRaises(ValueError):
            CreatorIntegrations(cfg)

    def test_explicit_mounted_configuration_and_admin_routes(self):
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / 'apps.json'
            with patch.dict(os.environ, {'CORTE_CREATOR_INTEGRATIONS_FILE': str(file)}):
                with self.assertLogs('cloud.creator_integration'):
                    self.assertFalse(any(CreatorIntegrations.from_environment().prepare(space()).values()))
                file.write_text(json.dumps(manifest()), encoding='utf-8')
                self.assertTrue(CreatorIntegrations.from_environment().prepare(space())['pedidos'])
        self.assertTrue(operator_credentials_route('PUT', '/api/display/credenciales/'))
        self.assertTrue(operator_credentials_route('POST', '/api/publicaciones/shop/conexion/configurar'))
        self.assertFalse(operator_credentials_route('POST', '/api/publicaciones/shop/conexion/autorizar'))
        self.assertFalse(operator_credentials_route('GET', '/api/display/estado'))
