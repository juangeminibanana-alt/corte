"""Contratos públicos de TikTok Business v1.3. Ninguna prueba llama a TikTok."""
import json
import sys
import unittest
from email import policy
from email.parser import BytesParser
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'hub'))
sys.path.insert(0, str(ROOT))

from cloud.community_business import BusinessClient
from creatorhub.errores import ErrorDominio


class FakeTransport:
    def __init__(self, *responses):
        self.responses = iter(responses)
        self.calls = []

    def __call__(self, method, path, headers, body):
        url = urlsplit(path)
        self.calls.append((method, url.path, parse_qs(url.query), headers, json.loads(body) if body else None))
        result = next(self.responses)
        if isinstance(result, Exception):
            raise result
        if isinstance(result, tuple):
            return result
        return 200, json.dumps({'code': 0, 'data': result}).encode()


class CommunityBusinessTest(unittest.TestCase):
    def test_photo_upload_wire_and_reply_only_use_uploaded_image(self):
        photo = SimpleNamespace(mime='image/webp', datos=b'synthetic-binary\0\xff')
        transport = Mock(side_effect=[
            (200, b'{"code":0,"data":{"image_uri":"uploaded123","width":720,"height":900}}'),
            (200, b'{"code":0,"data":{"comment_id":"reply"}}'),
        ])
        api = BusinessClient(transport)
        prepared = api.upload_comment_image('token', 'creator', photo)
        self.assertEqual(api.reply_with_image('token', 'creator', 'video', 'parent', prepared), {'id': 'reply'})
        method, url, headers, body = transport.call_args_list[0].args
        self.assertEqual((method, url, headers['Access-Token']),
                         ('POST', '/open_api/v1.3/business/comment/image/upload/', 'token'))
        parsed = BytesParser(policy=policy.default).parsebytes(
            f'Content-Type: {headers["Content-Type"]}\r\nMIME-Version: 1.0\r\n\r\n'.encode() + body)
        fields = {part.get_param('name', header='content-disposition'): part for part in parsed.iter_parts()}
        self.assertEqual(set(fields), {'business_id', 'image_file'})
        self.assertEqual(fields['business_id'].get_payload(decode=True), b'creator')
        attachment = fields['image_file']
        self.assertEqual((attachment.get_content_type(), attachment.get_payload(decode=True)),
                         ('image/webp', photo.datos))
        method, url, headers, body = transport.call_args_list[1].args
        self.assertEqual((method, url, headers['Content-Type']), ('POST', '/open_api/v1.3/business/comment/reply/create/', 'application/json'))
        self.assertEqual(json.loads(body), {'business_id': 'creator', 'video_id': 'video', 'comment_id': 'parent',
                                            'image_uri': 'uploaded123', 'image_width': 720, 'image_height': 900})
        for bad in ({'width': 720, 'height': 900}, {'image_uri': 'id', 'width': True, 'height': 900}):
            transport = Mock(return_value=(200, json.dumps({'code': 0, 'data': bad}).encode()))
            with self.assertRaises(ErrorDominio):
                BusinessClient(transport).upload_comment_image('token', 'creator', photo)
            transport.assert_called_once()

    def test_filtered_photo_resolution_uses_only_matching_comment_or_reply(self):
        rows = {'comments': [{'comment_id': 'extra', 'image_url': 'not-ours'}, {'comment_id': 'child', 'image_url': 'ours'}]}
        transport = FakeTransport(rows, rows)
        client = BusinessClient(transport)
        self.assertEqual(client.comment_image('token', 'creator', 'video', 'child'), 'ours')
        self.assertIsNone(client.comment_image('token', 'creator', 'video', 'removed'))
        self.assertEqual(json.loads(transport.calls[0][2]['comment_ids'][0]), ['child'])

    def test_retry_after_fecha_pasada_e_invalida(self):
        for valor, espera in [('Wed, 21 Oct 2015 07:28:00 GMT', 0), ('not-a-date', None), (None, None)]:
            with self.subTest(valor=valor):
                cliente = BusinessClient(FakeTransport((429, b'', valor)))
                with self.assertRaises(ErrorDominio) as fallo:
                    cliente.conversations('token', 'id')
                self.assertEqual(fallo.exception.reintentar_en_s, espera)

    def test_exchange_refresh_and_verify_scope_without_leaking_auth(self):
        tokens = dict(access_token='token', refresh_token='refresh', open_id='profile',
                      expires_in=86400, refresh_token_expires_in=31536000, scope='comment.list')
        transport = FakeTransport(tokens, {**tokens, 'refresh_token': 'rotated'}, {
            'scope': 'comment.list,video.list', 'app_id': 'app', 'creator_id': 'profile',
        }, {'scope': 'comment.list', 'app_id': 'app', 'creator_id': 'other'})
        client = BusinessClient(transport)
        redirect = 'https://example.test/oauth/'
        self.assertEqual(client.exchange('app', 'secret', 'code', redirect), tokens)
        self.assertEqual(client.refresh('app', 'secret', 'refresh')['refresh_token'], 'rotated')
        self.assertEqual(client.verify_scopes('app', 'token', 'profile'), ['comment.list', 'video.list'])
        with self.assertRaises(ErrorDominio) as mismatch:
            client.verify_scopes('app', 'token', 'profile')
        self.assertEqual(mismatch.exception.http, 409)
        self.assertEqual(transport.calls[0][4], dict(client_id='app', client_secret='secret',
                         grant_type='authorization_code', auth_code='code', redirect_uri=redirect))
        self.assertEqual(transport.calls[1][4]['grant_type'], 'refresh_token')
        self.assertEqual(transport.calls[2][4], {'app_id': 'app', 'access_token': 'token'})
        self.assertTrue(all(call[0] == 'POST' and not call[2] and 'Access-Token' not in call[3] for call in transport.calls))

    def test_video_comments_and_public_reply(self):
        row = {'comment_id': 'parent', 'text': '¿Talla?', 'create_time': '45', 'replies': 1, 'username': 'cliente'}
        transport = FakeTransport({'videos': [{'item_id': 'vid', 'caption': 'Prenda', 'comments': 2}], 'has_more': False},
                                  {'comments': [row], 'has_more': True, 'cursor': 23},
                                  {'comments': [{**row, 'comment_id': 'child', 'owner': True,
                                                 'parent_comment_id': 'parent'}], 'has_more': False},
                                  {'comment_id': 'sent', 'video_id': 'vid', 'parent_comment_id': 'parent'})
        client = BusinessClient(transport)
        video = client.videos('access', 'profile')['items'][0]
        self.assertEqual((video['id'], video['comentarios']), ('vid', 2))
        self.assertIn('thumbnail_url', json.loads(transport.calls[0][2]['fields'][0]))
        page = client.comments('access', 'profile', 'vid', '3')
        self.assertEqual(page['cursor'], '23')
        self.assertEqual((page['items'][0]['autor'], page['items'][0]['texto']), ('cliente', '¿Talla?'))
        child = client.replies('access', 'profile', 'vid', 'parent')['items'][0]
        self.assertTrue(child['propio'])
        self.assertEqual(child['padre_id'], 'parent')
        self.assertEqual(client.reply_comment('access', 'profile', 'vid', 'parent', 'Mediana'), {'id': 'sent'})
        self.assertEqual(transport.calls[3][4], dict(business_id='profile', video_id='vid', comment_id='parent', text='Mediana'))
        self.assertEqual(transport.calls[3][1], '/open_api/v1.3/business/comment/reply/create/')
        self.assertTrue(all(call[3]['Access-Token'] == 'access' for call in transport.calls))

    def test_filtered_cover_only_uses_the_requested_video(self):
        data = {'videos': [{'item_id': 'another', 'thumbnail_url': 'wrong'}, {'item_id': 'mine', 'thumbnail_url': 'own'}]}
        transport = FakeTransport(data, data)
        client = BusinessClient(transport)
        self.assertEqual(client.video_cover('token', 'profile', 'mine'), 'own')
        self.assertIsNone(client.video_cover('token', 'profile', 'absent'))
        query = transport.calls[0][2]
        self.assertEqual(json.loads(query['filters'][0]), {'video_ids': ['mine']})
        self.assertEqual(json.loads(query['fields'][0]), ['item_id', 'thumbnail_url'])

    def test_both_conversation_types_and_independent_cursors(self):
        def conv(value, date):
            return {'conversation_id': value, 'update_time': date}
        transport = FakeTransport({'conversations': [conv('accepted', 1000)], 'has_more': False},
                                  {'conversations': [conv('request', 2000)], 'has_more': True, 'cursor': 21},
                                  {'conversations': [], 'has_more': False})
        client = BusinessClient(transport)
        page = client.conversations('token', 'profile')
        self.assertEqual([item['id'] for item in page['items']], ['request', 'accepted'])
        self.assertEqual([call[2]['conversation_type'][0] for call in transport.calls], ['SINGLE', 'STRANGER'])
        self.assertIsNone(client.conversations('token', 'profile', page['cursor'])['cursor'])
        self.assertEqual(transport.calls[-1][2]['cursor'], ['21'])
        self.assertEqual(len(transport.calls), 3)

    def test_messages_opaque_conversation_id_and_send_body(self):
        cid = 'ab/c+de=='
        first = dict(message_id='1', message_type='TEXT', sender='cliente', timestamp=1010,
                     from_user={'id': 'reader'}, text={'body': 'Hola'})
        second = dict(message_id='2', message_type='IMAGE', sender='business', timestamp=1020,
                      from_user={'id': 'profile'})
        transport = FakeTransport({'messages': [second, first]}, {'message': {'message_id': 'sent'}})
        client = BusinessClient(transport)
        page = client.messages('token', 'profile', cid)
        self.assertEqual(transport.calls[0][2]['conversation_id'], [cid])
        self.assertEqual([i['propio'] for i in page['items']], [False, True])
        self.assertEqual([i['texto'] for i in page['items']], ['Hola', ''])
        self.assertEqual(client.send_message('token', 'profile', cid, '¡Hola!'), {'id': 'sent'})
        self.assertEqual(transport.calls[1][4], dict(business_id='profile', recipient_type='CONVERSATION',
                         recipient=cid, message_type='TEXT', text={'body': '¡Hola!'}))
        with self.assertRaises(ErrorDominio):
            client.messages('token', 'profile', cid, cursor='1')
        self.assertEqual(len(transport.calls), 2)

    def test_unknown_write_result_never_retried_and_no_raw_errors(self):
        for failure in (TimeoutError('private token'), (503, b'private data'), (200, b'not json'), {},
                        (200, b'{"code":50000,"message":"private data"}')):
            with self.subTest(failure=failure):
                transport = FakeTransport(failure)
                with self.assertRaises(ErrorDominio) as error:
                    BusinessClient(transport).send_message('token', 'profile', 'cid', 'draft')
                self.assertEqual(error.exception.codigo, 'envio_sin_confirmar')
                self.assertNotIn('private', str(error.exception))
                self.assertEqual(len(transport.calls), 1)
        for code, status in ((40001, 403), (40103, 409), (40100, 429), (40002, 400)):
            with self.subTest(code=code):
                transport = FakeTransport((200, json.dumps({'code': code, 'message': 'private content'}).encode()))
                with self.assertRaises(ErrorDominio) as error:
                    BusinessClient(transport).comments('token', 'profile', 'vid')
                self.assertEqual(error.exception.http, status)
                self.assertNotIn('private', str(error.exception))

    def test_invalid_text_and_cursors_fail_before_network(self):
        transport = FakeTransport()
        client = BusinessClient(transport)
        for fn in (lambda: client.reply_comment('token', 'profile', 'vid', 'cid', 'x' * 1201),
                   lambda: client.send_message('token', 'profile', 'cid', ' '),
                   lambda: client.conversations('token', 'profile', '12..1'),
                   lambda: client.comments('token', 'profile', 'vid', 'a')):
            with self.assertRaises(ErrorDominio) as error:
                fn()
            self.assertEqual(error.exception.http, 422)
        self.assertEqual(transport.calls, [])


if __name__ == '__main__':
    unittest.main()
