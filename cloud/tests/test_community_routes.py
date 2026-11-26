"""Acceso real por HTTP con tokens sintéticos y dobles de las APIs externas."""
import os
import base64
from io import BytesIO
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from cloud.tests import test_native_auth
from creatorhub.errores import ErrorDominio
from creatorhub.interfaces import RespuestaImagen
from PIL import Image


class CommunityRoutesTests(unittest.TestCase):
    def setUp(self):
        self.web = test_native_auth.NativeWebTests()
        self.web.setUp()
        self.addCleanup(self.web.tearDown)
        env = patch.dict(os.environ, CORTE_ENCRYPTION_KEY='synthetic-test-key-' * 3)
        env.start()
        self.addCleanup(env.stop)
        self.web.hub.rutas.secretos = self.web.folder.name
        self.web.hub.boveda.leer.return_value = {'open_id': 'creator-test'}
        self.scope = self.web.owner.get('/api/cloud/session', base_url=self.web.base).json['cache_scope']
        self.prefix = '/api/comunidad/'
        self.config = {'app_key': '1234', 'app_secret': 'synthetic-app-secret',
                       'authorization_url': 'https://www.tiktok.com/v2/auth/authorize/?client_key=abc'}
        self.business = self.web.app.extensions['comunidad_proveedores']['business']
        self.shop = self.web.app.extensions['comunidad_proveedores']['shop']

    def api(self, path, body=None, **kw):
        return (kw.pop('client', self.web.owner)).open(self.prefix + path,
                   method='GET' if body is None else 'POST', json=body, base_url=self.web.base,
                   headers={**self.web.headers, 'X-Corte-Cache-Scope': self.scope, **kw})

    def connect(self, provider, client=None, headers=None):
        config = self.config.copy()
        if provider == 'shop':
            config['authorization_url'] = 'https://services.tiktokshop.com/open/authorize?service_id=123'
        self.assertEqual(self.api(provider + '/configurar', config).status_code, 200)
        client = client or self.web.owner
        start = self.api(provider + '/autorizar', {}, client=client, **(headers or {}))
        url = urlsplit(start.json['url'])
        nonce = parse_qs(url.query)['state'][0]
        cb = '/oauth/comunidad/' + ('business/' if provider == 'business' else 'shop')
        return lambda: client.get(cb, base_url=self.web.base, query_string={'state': nonce, 'code': 'one-code'})

    def business_exchange(self, permissions, client=None, headers=None):
        callback = self.connect('business', client, headers)
        raw = dict(access_token='private-access', refresh_token='private-refresh', open_id='social-account',
                   expires_in=1000, refresh_token_expires_in=3000)
        with (
            patch.object(self.business, 'exchange', return_value=raw) as exch,
            patch.object(self.business, 'verify_scopes', return_value=permissions),
        ):
            self.assertEqual(callback().status_code, 200)
            self.assertNotEqual(callback().status_code, 200)
            exch.assert_called_once()

    def test_limite_del_proveedor_llega_al_cliente(self):
        self.business_exchange(['message.list.read'])
        with patch.object(self.business, '_transport', return_value=(429, b'', '42')) as upstream:
            response = self.api('directos/hilos')
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers['Retry-After'], '42')
        self.assertEqual(response.json['error']['codigo'], 'limite')
        upstream.assert_called_once()

    def test_sesion_aislamiento_y_cache(self):
        self.assertEqual(self.api('estado', client=self.web.client).status_code, 401)
        self.assertEqual(self.api('estado', **{'X-Corte-Cache-Scope': 'a' * 64}).status_code, 409)
        initial = self.api('estado')
        self.assertIn('no-store', initial.headers['Cache-Control'])
        self.assertFalse(initial.json['canales']['directos']['leer'])
        self.business_exchange(['message.list.read'])
        state = self.api('estado')
        self.assertTrue(state.json['canales']['directos']['leer'])
        self.assertFalse(state.json['canales']['directos']['responder'])
        self.assertFalse(state.json['canales']['comentarios']['leer'])
        self.assertNotIn('private-access', state.text)
        vault = next(Path(self.web.folder.name).glob('comunidad-*.aesgcm'))
        self.assertNotIn(b'private-refresh', vault.read_bytes())
        self.web.hub.boveda.leer.return_value = {'open_id': 'another-creator'}
        self.assertEqual(self.api('estado').status_code, 409)

    def test_comentarios_hilos_respuestas_y_credenciales_del_dispositivo(self):
        token = self.web.grant()['token']
        self.business_exchange(['video.list', 'comment.list', 'comment.list.manage'],
                               self.web.client, {'Authorization': 'Bearer ' + token})
        def page(item):
            return {'items': [{'id': item}], 'cursor': None}
        with (
            patch.object(self.business, 'videos', return_value=page('video')),
            patch.object(self.business, 'comments', return_value=page('comment')),
            patch.object(self.business, 'replies', return_value=page('reply')),
            patch.object(self.business, 'reply_comment') as did_reply,
        ):
            video = self.api('comentarios/hilos').json['items'][0]['id']
            url = 'comentarios/hilos/' + video + '/mensajes'
            comment = self.api(url).json['items'][0]['id']
            self.assertEqual(self.api(url + '?comentario_id=' + comment).status_code, 200)
            self.assertEqual(self.api(url, {'texto': 'Prueba', 'comentario_id': video}).status_code, 409)
            did_reply.assert_not_called()
            self.assertTrue(self.api(url, {'texto': 'Prueba', 'comentario_id': comment}).json['ok'])
            did_reply.assert_called_once_with('private-access', 'social-account', 'video', 'comment', 'Prueba')
            self.api('business/desconectar', {})
            self.assertEqual(self.api(url).status_code, 409)

    def test_mensajes_privados_sin_escritura_y_token_revocado(self):
        self.business_exchange(['message.list.read'])
        page = {'items': [{'id': 'thread/+==', 'titulo': 'Ejemplo'}], 'cursor': '1.x'}
        with patch.object(self.business, 'conversations', return_value=page):
            listing = self.api('directos/hilos').json
        thread = listing['items'][0]['id']
        url = 'directos/hilos/' + thread + '/mensajes'
        with patch.object(self.business, 'send_message') as send:
            self.assertEqual(self.api(url, {'texto': 'Texto de prueba'}).status_code, 403)
            send.assert_not_called()
        with patch.object(self.business, 'messages',
                          side_effect=ErrorDominio('reautorizar_tiktok', 'Reconectar', 409)):
            result = self.api(url)
        self.assertEqual(result.json['error']['codigo'], 'reautorizar_comunidad')
        self.assertFalse(self.api('estado').json['canales']['directos']['leer'])

    def test_portada_del_video_firmada_revalida_ambito_y_permiso(self):
        self.business_exchange(['video.list', 'comment.list'])
        cdn = 'https://p16-sign-va.tiktokcdn.com/cover.jpg?signature=private'
        with patch.object(self.business, 'videos', return_value={'items': [
                {'id': 'first', 'thumbnail_url': cdn}, {'id': 'second'}]}):
            listing = self.api('comentarios/hilos')
        self.assertNotIn('signature', listing.text)
        self.assertIsNone(listing.json['items'][1]['portada_url'])
        url = listing.json['items'][0]['portada_url']
        with patch('cloud.community_routes.image_response', return_value=b'cover') as download:
            response = self.web.owner.get(url, base_url=self.web.base)
            self.assertEqual((response.status_code, response.data), (200, b'cover'))
            download.assert_called_once_with(cdn)
            self.assertEqual(self.web.client.get(url, base_url=self.web.base).status_code, 401)
            self.assertEqual(self.web.owner.get(url, base_url=self.web.base,
                             headers={'X-Corte-Cache-Scope': 'a' * 64}).status_code, 409)
            self.api('business/desconectar', {})
            self.assertEqual(self.web.owner.get(url, base_url=self.web.base).status_code, 409)
            download.assert_called_once()

    def test_portada_display_ya_descargada_del_mismo_video_tiene_prioridad(self):
        self.business_exchange(['video.list', 'comment.list'])
        local = Path(self.web.folder.name) / 'image.webp'
        local.write_bytes(b'cached-webp')
        with (patch.object(self.business, 'videos', return_value={'items': [{'id': '101'}]}),
              patch.object(self.web.hub.imagenes, 'ruta_original', return_value=str(local)) as original,
              patch.object(self.web.hub.imagenes, 'servir', return_value=RespuestaImagen(200, [
                  ('Content-Type', 'image/webp'), ('ETag', '"version-md"')], str(local))) as cached,
              patch.object(self.business, 'video_cover') as lookup,
              patch('cloud.community_routes.image_response') as remote):
            item = self.api('comentarios/hilos').json['items'][0]
            original.assert_called_once_with('v', '101')
            result = self.web.owner.get(item['portada_url'], base_url=self.web.base)
            try:
                self.assertEqual((result.status_code, result.data, result.mimetype), (200, b'cached-webp', 'image/webp'))
                self.assertEqual(result.headers['ETag'], '"version-md"')
                self.assertIn('no-store', result.headers['Cache-Control'])
            finally:
                result.close()
            cached.assert_called_once_with('v', '101', None, 'md', solo_cache=True)
            lookup.assert_not_called()
            remote.assert_not_called()

    def test_fotos_en_hilo_y_respuestas_revalidan_sesion_permiso_y_cuenta(self):
        self.business_exchange(['video.list', 'comment.list'])
        canales = self.api('estado').json['canales']
        self.assertFalse(canales['comentarios']['responder_imagen'])
        self.assertNotIn('responder_imagen', canales['directos'])
        cdn = 'https://p16-sign-va.tiktokcdn.com/foto.png?signature=privada'
        def listado(items):
            return dict(items=items, cursor=None)
        with (patch.object(self.business, 'videos', return_value=listado([{'id': 'v'}])),
              patch.object(self.business, 'comments', return_value=listado([
                  {'id': 'c', 'tipo': 'IMAGE', 'image_url': cdn},
                  {'id': 'externa', 'tipo': 'IMAGE', 'image_url': 'https://example.test/foto.png'}])),
              patch.object(self.business, 'replies', return_value=listado([{'id': 'r', 'tipo': 'IMAGE', 'image_url': cdn}])),
              patch('cloud.community_routes.comment_image_response', return_value=b'synthetic') as download):
            video = self.api('comentarios/hilos').json['items'][0]['id']
            path = 'comentarios/hilos/' + video + '/mensajes'
            comments = self.api(path)
            self.assertNotIn('signature', comments.text)
            comment, external = comments.json['items']
            self.assertNotIn('imagen_url', external)
            reply, = self.api(path + '?comentario_id=' + comment['id']).json['items']
            self.assertNotEqual(comment['imagen_url'], reply['imagen_url'])
            for item in (comment, reply):
                url = item['imagen_url']
                self.assertEqual(self.web.client.get(url, base_url=self.web.base).status_code, 401)
                self.assertEqual(self.web.owner.get(url, base_url=self.web.base).data, b'synthetic')
                self.assertEqual(self.web.owner.get(url, base_url=self.web.base,
                                 headers={'X-Corte-Cache-Scope': '1' * 64}).status_code, 409)
            with (patch('cloud.community_routes.time.monotonic', return_value=1e20),
                  patch.object(self.business, 'comment_image', return_value=cdn) as fresh):
                self.assertEqual(self.web.owner.get(url, base_url=self.web.base).data, b'synthetic')
                fresh.assert_called_once_with('private-access', 'social-account', 'v', 'r')
            self.assertEqual(self.api(path + '/foto', {}).status_code, 403)
            self.api('business/desconectar', {})
            self.assertEqual(self.web.owner.get(url, base_url=self.web.base).status_code, 409)
            self.assertEqual(download.call_count, 3)

    def test_respuesta_foto_valida_destino_firma_y_reintento_sin_publicar_dos_veces(self):
        self.business_exchange(['video.list', 'comment.list', 'comment.list.manage'])
        self.assertTrue(self.api('estado').json['canales']['comentarios']['responder_imagen'])
        image = BytesIO()
        Image.new('RGB', (400, 500)).save(image, 'PNG', compress_level=0)
        content = image.getvalue()
        payload = {'imagen': {'mime': 'image/png', 'base64': base64.b64encode(content).decode()},
                   'solicitud_id': '12345678-90ab-4abc-bcde-123456789abc'}
        uploaded = {'image_uri': 'uri-privada', 'image_width': 400, 'image_height': 500}
        with (patch.object(self.business, 'videos', return_value={'items': [{'id': 'v'}, {'id': 'otro'}]}),
              patch.object(self.business, 'comments', return_value={'items': [{'id': 'p'}, {'id': 'q'}]}),
              patch.object(self.business, 'upload_comment_image', return_value=uploaded) as upload,
              patch.object(self.business, 'reply_with_image') as send):
            v, other = self.api('comentarios/hilos').json['items']
            path = 'comentarios/hilos/' + v['id'] + '/mensajes'
            p, q = self.api(path).json['items']
            payload['comentario_id'] = p['id']
            self.assertEqual(self.api(path.replace(v['id'], other['id']) + '/foto', payload).status_code, 409)
            self.assertEqual(self.api(path + '/foto', payload, client=self.web.client).status_code, 401)
            self.assertEqual(self.api(path + '/foto', payload, **{'X-Corte-Cache-Scope': '1' * 64}).status_code, 409)
            self.assertEqual(self.api(path + '/foto', {**payload, 'imagen': {'base64': 'QQ==', 'mime': 'image/png'}}).status_code, 422)
            self.assertEqual(self.api(path + '/foto', {**payload, 'solicitud_id': ''}).status_code, 422)
            upload.assert_not_called()
            send.assert_not_called()
            for _ in range(2):
                self.assertEqual(self.api(path + '/foto', payload).json, {'ok': True})
            send.assert_called_once_with('private-access', 'social-account', 'v', 'p', uploaded)
            self.assertEqual(upload.call_args.args[2].datos, content)
            self.assertEqual(self.api(path + '/foto', {**payload, 'comentario_id': q['id']}).status_code, 409)
            self.assertEqual(upload.call_count, 1)
            send.side_effect = ErrorDominio('envio_sin_confirmar', 'Revisa el hilo.', 503)
            second = {**payload, 'solicitud_id': 'abcdef00-abcd-4def-9abc-abcdef012345'}
            for _ in range(2):
                response = self.api(path + '/foto', second)
                self.assertEqual(response.json['error']['codigo'], 'envio_sin_confirmar')
            self.assertEqual(send.call_count, 2)
            self.assertEqual(upload.call_count, 2)

    def test_tienda_y_cambio_invalidan_hilos(self):
        cb = self.connect('shop')
        grant = dict(open_id='seller', access_token='shop-token', access_expira_at=time.time()+3600,
                     granted_scopes=['seller.customer_service','seller.authorization.info'])
        with patch.object(self.shop, 'exchange', return_value=grant):
            self.assertEqual(cb().status_code, 200)
        stores = [dict(id=str(i), nombre='Tienda '+str(i), region='MX', cipher='private-'+str(i)) for i in (1,2)]
        with (
            patch.object(self.shop, 'shops', return_value=stores),
            patch.object(self.shop, 'conversations', return_value={'items':[{'id':'7'}], 'cursor':None}),
        ):
            self.assertTrue(self.api('estado').json['proveedores']['shop']['requiere_tienda'])
            self.assertNotIn('cipher', self.api('shop/tiendas').text)
            self.assertEqual(self.api('shop/tienda', {'id':'1'}).status_code, 200)
            thread = self.api('compradores/hilos').json['items'][0]['id']
            self.api('shop/tienda', {'id':'2'})
            self.assertEqual(self.api('compradores/hilos/'+thread+'/mensajes', {'texto':'Prueba'}).status_code, 409)
