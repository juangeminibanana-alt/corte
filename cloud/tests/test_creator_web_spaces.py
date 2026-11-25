"""Signed-in creators receive separate vaults, sales and application data."""
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from cloud.app import Settings, create_app
from cloud.creator_callbacks import CreatorCallbacks
from creatorhub.hub import iniciar_hub
from creatorhub.interfaces import OpcionesHub


class WebSpaceTests(unittest.TestCase):
    base = 'https://corte.example'

    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {'CORTE_PUBLIC_URL': self.base,
                                                 'CORTE_ENCRYPTION_KEY': 'synthetic-data-key-' * 3}))
        self.enterContext(patch('creatorhub.hub.crear_transporte_real', return_value=Mock()))
        self.owner = iniciar_hub(OpcionesHub(modo='real', nube=True, sin_lan=True,
                                             raiz_datos=tmp, sync_al_iniciar=False))
        self.addCleanup(self.owner.detener, 10)
        with self.owner.almacen.escritor() as db:
            db.execute("INSERT INTO ordenes(order_id,creada_at,estado,huella,actualizado_at) "
                       "VALUES('owner-sale-771',?,'SETTLED','test',?)", [int(time.time())] * 2)
        self.owner.boveda.mutar(lambda d: d.update(open_id='only-owner-has-shop'))
        self.firebase = Mock(multicreator=True, owner_uid='owner')
        self.firebase.web_config = {'authDomain': 'corte-test.firebaseapp.com'}
        self.firebase.verify_session.side_effect = lambda v: {'uid': v} if v in ('owner', 'guest') else None
        self.firebase.is_original_owner.side_effect = lambda claims: claims['uid'] == 'owner'
        self.firebase.allowed.side_effect = lambda claims: claims['uid'] in ('owner', 'guest')
        self.app = create_app(Settings(self.base, 'session-test-' * 4, '', tmp, tmp,
                                       auth_provider='firebase'), self.owner, self.firebase)
        self.addCleanup(self.app.extensions['creator_spaces'].close)
        self.app.testing = True
        self.tmp = tmp

    def browser(self, uid):
        client = self.app.test_client()
        client.set_cookie('__session', uid, domain='corte.example', secure=True)
        return client

    def test_owner_sales_stay_in_original_space_and_empty_creator_stays_empty(self):
        owner, guest = self.browser('owner'), self.browser('guest')
        route = '/api/ordenes'
        original = owner.get(route, base_url=self.base)
        self.assertEqual(original.status_code, 200)
        self.assertIn('owner-sale-771', original.get_data(as_text=True))
        first_visit = guest.get(route, base_url=self.base)
        self.assertEqual(first_visit.status_code, 200)
        self.assertNotIn('owner-sale-771', first_visit.get_data(as_text=True))
        self.assertNotIn('cache_scope', guest.get('/api/cloud/session', base_url=self.base).json)
        self.assertIn('cache_scope', owner.get('/api/cloud/session', base_url=self.base).json)
        self.assertIn('owner-sale-771', owner.get(route, base_url=self.base).get_data(as_text=True))
        self.assertEqual(self.app.test_client().get(route, base_url=self.base).status_code, 401)

    def test_new_creator_can_write_private_notes_while_tiktok_is_pending(self):
        owner, guest = self.browser('owner'), self.browser('guest')
        headers = {'Origin': self.base, 'X-CH-Hub': '1'}
        guest_status = guest.get('/api/cloud/session', base_url=self.base).json
        self.assertIs(guest_status['espacio_creador'], True)
        self.assertFalse(any(guest_status['integraciones'].values()))
        self.assertNotIn('espacio_creador', owner.get('/api/cloud/session', base_url=self.base).json)
        note = {'id': '0f545537-e1ca-49eb-862a-5ac96981aa61', 'entidad': 'general',
                'entidad_id': None, 'texto': 'Nota privada del segundo creador'}
        result = guest.post('/api/notas', base_url=self.base, headers=headers, json=note)
        self.assertIn(result.status_code, (200, 201), result.get_data(as_text=True))
        self.assertIn(note['texto'], str(guest.get('/api/notas', base_url=self.base).json))
        self.assertNotIn(note['texto'], str(owner.get('/api/notas', base_url=self.base).json))
        self.assertEqual(guest.post('/api/display/autorizar-gestion', base_url=self.base,
                                    headers=headers, json={'confirmar': True}).status_code, 409)
        self.assertEqual(guest.put('/api/cloud/tiktok/credentials', base_url=self.base,
                                   headers=headers, json={}).status_code, 403)

    def test_callback_index_preserves_uid_namespace_through_restarts(self):
        service = CreatorCallbacks(self.tmp)
        state = 'unique-test-state'
        service.remember(state, 'a' * 64)
        self.assertEqual(CreatorCallbacks(self.tmp).lookup(state), 'a' * 64)
        self.assertIsNone(service.lookup('another-test-state'))
        self.assertNotIn(state.encode(), Path(self.tmp, 'publication_callbacks.sqlite').read_bytes())
