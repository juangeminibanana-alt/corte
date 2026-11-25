"""Contratos Seller con transporte simulado, sin contactar a compradores."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hub'))

from cloud.community_shop import ShopProvider
from creatorhub.errores import ErrorDominio, ErrorTimeoutLectura
from creatorhub.tiktok.firma import generar_firma


class SellerCommunityTests(unittest.TestCase):
    def setUp(self):
        self.transport = Mock()
        self.seller = ShopProvider(self.transport, now=lambda: 1000)
        self.config = {'app_key': 'demo-key', 'app_secret': 'demo-secret',
                       'authorization_url': 'https://services.tiktokshop.com/open/authorize?service_id=1234'}
        self.tokens = {'user_type': 0, 'open_id': 'seller-one', 'access_token': 'access-one',
                       'refresh_token': 'refresh-one', 'access_token_expire_in': 2000, 'refresh_token_expire_in': 9000,
                       'granted_scopes': ['seller.customer_service', 'seller.authorization.info']}
        self.respond(self.tokens)
        self.grant = self.seller.exchange(self.config, 'code')
        self.transport.reset_mock()

    def respond(self, data):
        self.transport.manejar.return_value = (200, {'code': 0, 'data': data})

    def test_conserva_el_plazo_del_429(self):
        self.transport.manejar.return_value = (429, {})
        self.transport.cabeceras_respuesta.return_value = {'retry-after': '23'}
        with self.assertRaises(ErrorDominio) as fallo:
            self.seller.shops(self.config, self.grant)
        self.assertEqual((fallo.exception.http, fallo.exception.reintentar_en_s), (429, 23))
        self.transport.manejar.assert_called_once()

    def request_args(self):
        method, url, headers, body = self.transport.manejar.call_args.args
        uri = urlsplit(url)
        params = {k: vs[0] for k, vs in parse_qs(uri.query).items()}
        return method, uri.path, params, headers, body

    def test_oauth_accepts_seller_url_and_rebuilds_state(self):
        url = self.seller.authorization_url(self.config, 'fresh')
        self.assertEqual(parse_qs(urlsplit(url).query), {'service_id': ['1234'], 'state': ['fresh']})
        for bad in ('https://shop.tiktok.com/alliance/creator/auth?app_key=x',
                    'https://services.mx.tiktokshop.com.example/open/authorize?service_id=123',
                    'https://services.mx.tiktokshop.com/open/authorize?service_id=1&service_id=2'):
            with self.subTest(bad=bad), self.assertRaises(ErrorDominio):
                self.seller.authorization_url({**self.config, 'authorization_url': bad}, 'fresh')

    def test_exchange_refresh_bind_to_seller_identity_and_use_absolute_expiry(self):
        grant = self.seller.exchange(self.config, 'abc')
        _, path, params, _, _ = self.request_args()
        self.assertEqual((path, params['grant_type'], params['auth_code']), ('/api/v2/token/get', 'authorized_code', 'abc'))
        self.assertEqual(grant['access_expira_at'], 2000)
        self.respond({**self.tokens, 'refresh_token': 'rotated'})
        self.assertEqual(self.seller.refresh(self.config, grant)['refresh_token'], 'rotated')
        _, path, params, _, _ = self.request_args()
        self.assertEqual((path, params['refresh_token']), ('/api/v2/token/refresh', 'refresh-one'))
        for changes in ({'user_type': 1}, {'user_type': False}, {'open_id': 'another'},
                        {'granted_scopes': ['seller.authorization.info']}, {'access_token_expire_in': 999}):
            self.respond({**self.tokens, **changes})
            with self.subTest(changes=changes), self.assertRaises(ErrorDominio):
                self.seller.refresh(self.config, grant)

    def test_list_shops_and_page_through_conversations(self):
        self.respond({'shops': [{'id': '11', 'name': 'Mi tienda', 'region': 'MX', 'cipher': 'cipher1'}]})
        self.assertEqual(self.seller.shops(self.config, self.grant),
                         [{'id': '11', 'nombre': 'Mi tienda', 'region': 'MX', 'cipher': 'cipher1'}])
        _, path, query, headers, body = self.request_args()
        self.assertEqual(path, '/authorization/202309/shops')
        self.assertNotIn('shop_cipher', query)
        self.assertEqual(headers['x-tts-access-token'], self.grant['access_token'])
        self.assertEqual(query['sign'], generar_firma(path, query, body, self.config['app_secret']))
        self.respond({'conversations': [{'id': '55', 'can_send_message': False,
                                        'participants': [{'role': 'BUYER', 'nickname': 'Cliente'}],
                                        'latest_message': {'type': 'TEXT', 'content': '{"content":"¿Hay stock?"}'}}],
                      'next_page_token': 'next/page'})
        page = self.seller.conversations(self.config, self.grant, 'cipher1', 'previous/page')
        self.assertEqual(page, {'items': [{'id': '55', 'titulo': 'Cliente', 'texto': '¿Hay stock?', 'puede_responder': False}],
                                'cursor': 'next/page', 'has_more': True})
        _, path, query, _, _ = self.request_args()
        self.assertEqual((path, query['shop_cipher'], query['page_size'], query['page_token']),
                         ('/customer_service/202309/conversations', 'cipher1', '20', 'previous/page'))

    def test_reads_messages_without_marking_read_or_disclosing_hidden_text(self):
        self.respond({'messages': [{'id': '56', 'is_visible': False, 'type': 'TEXT',
                                    'content': '{"content":"invisible"}', 'plaintext': 'also invisible'},
                                   {'id': '57', 'type': 'PRODUCT_CARD', 'plaintext': 'Producto'}]})
        page = self.seller.messages(self.config, self.grant, 'cipher1', '55')
        self.assertNotIn('invisible', str(page))
        self.assertEqual(page['items'][1]['texto'], 'Producto')
        self.assertEqual((page['cursor'], page['has_more']), (None, False))
        method, path, params, _, _ = self.request_args()
        self.assertEqual((method, path, params['page_size']), ('GET', '/customer_service/202309/conversations/55/messages', '10'))
        self.transport.manejar.assert_called_once()

    def test_text_reply_is_single_signed_request_and_returns_receipt(self):
        self.respond({'message_id': '99'})
        text = '¡Hola! "Sí"'
        self.assertEqual(self.seller.reply(self.config, self.grant, 'private-cipher', '55', text), {'id': '99'})
        method, path, query, _, body = self.request_args()
        self.assertEqual((method, path), ('POST', '/customer_service/202606/conversations/55/messages'))
        self.assertEqual(query['shop_cipher'], 'private-cipher')
        self.assertEqual(query['sign'], generar_firma(path, query, body, self.config['app_secret']))
        payload = json.loads(body)
        self.assertEqual((payload['type'], json.loads(payload['content']), payload['sender_role']),
                         ('TEXT', {'content': text}, 'CUSTOMER_SERVICE'))
        self.transport.manejar.assert_called_once()

    def test_ambiguous_reply_is_not_retried_and_rejections_are_safe(self):
        self.transport.manejar.side_effect = ErrorTimeoutLectura('test')
        with self.assertRaises(ErrorDominio) as ctx:
            self.seller.reply(self.config, self.grant, 'cipher', '55', 'Hola')
        self.assertEqual(ctx.exception.codigo, 'envio_sin_confirmar')
        self.transport.manejar.assert_called_once()
        self.transport.manejar.side_effect = None
        self.transport.manejar.return_value = (200, {'code': 105005, 'message': 'sensitive-upstream-string'})
        with self.assertRaises(ErrorDominio) as ctx:
            self.seller.conversations(self.config, self.grant, 'cipher')
        self.assertEqual(ctx.exception.http, 403)
        self.assertNotIn('sensitive-upstream-string', str(ctx.exception))

    def test_invalid_local_operations_never_hit_upstream(self):
        for grant, cipher, convo, text in (({**self.grant, 'user_type': 1}, 'x', '55', 'OK'),
                                           (self.grant, '', '55', 'OK'), (self.grant, 'x', 'a/b', 'OK'),
                                           (self.grant, 'x', '55', 'x' * 2001)):
            with self.subTest(convo=convo), self.assertRaises(ErrorDominio):
                self.seller.reply(self.config, grant, cipher, convo, text)
        self.transport.manejar.assert_not_called()
