"""Bandeja de TikTok. Las credenciales se aíslan por espacio, creador y proveedor."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import time
from collections import OrderedDict
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

from flask import Blueprint, Response, g, jsonify, request, send_file
from itsdangerous import BadData, URLSafeSerializer

from creatorhub.errores import ErrorDominio
from creatorhub.imagenes.claves import url_permitida
from creatorhub.nube import BovedaNube
from creatorhub.pagina_estado import pagina_estado
from cloud.community_business import BusinessClient
from cloud import community_images
from cloud.community_shop import CUSTOMER_SCOPE, SHOP_SCOPES, ShopProvider
from cloud.video_cover_proxy import comment_image_response, image_response


CALLBACKS = {'business': '/oauth/comunidad/business/', 'shop': '/oauth/comunidad/shop'}
CHANNELS = {'comentarios': 'business', 'directos': 'business', 'compradores': 'shop'}


def _body(*keys):
    value = request.get_json(silent=True)
    if not isinstance(value, dict) or set(value) != set(keys):
        raise ErrorDominio('parametros_invalidos', 'Revisa los datos de la solicitud.', 422)
    return value


def _missing():
    return ErrorDominio('reautorizar_comunidad', 'Vuelve a conectar esta cuenta desde Comunidad.', 409)


def _business_url(config, callback, state):
    message = 'Pega el enlace de autorización del titular de TikTok generado para el retorno indicado.'
    try:
        url = urlsplit(config['authorization_url'])
        pairs = parse_qsl(url.query, strict_parsing=True, max_num_fields=20)
    except ValueError:
        raise ErrorDominio('enlace_invalido', message, 422) from None
    params = dict(pairs)
    if (url.scheme != 'https' or url.netloc != 'www.tiktok.com' or url.fragment
            or url.path.rstrip('/') != '/v2/auth/authorize' or not pairs or len(params) != len(pairs)
            or params.get('redirect_uri', callback) != callback):
        raise ErrorDominio('enlace_invalido', message, 422)
    params.update(state=state, redirect_uri=callback, disable_auto_auth='1')
    return f'https://www.tiktok.com{url.path}?' + urlencode(params)


def _business_grant(raw, scopes):
    now = int(time.time())
    return dict(open_id=raw['open_id'], access_token=raw['access_token'], refresh_token=raw['refresh_token'],
                access_expira_at=now + int(raw['expires_in']),
                refresh_expira_at=now + int(raw['refresh_token_expires_in']), granted_scopes=list(scopes))


def _connected(grant):
    return bool(grant.get('open_id') and grant.get('access_token') and
                max(grant.get('access_expira_at', 0), grant.get('refresh_expira_at', 0)) > time.time())


def _rights(channel, data):
    grant = data.get('grant', {})
    scopes = set(grant.get('granted_scopes', []))
    active = _connected(grant)
    if channel == 'comentarios':
        read = {'video.list', 'comment.list'} <= scopes
        write = 'comment.list.manage' in scopes
    elif channel == 'directos':
        read = 'message.list.read' in scopes
        write = 'message.list.send' in scopes
    else:
        read = write = bool(data.get('tienda')) and CUSTOMER_SCOPE in scopes and not SHOP_SCOPES.isdisjoint(scopes)
    return {'conectado': active, 'leer': active and read, 'responder': active and read and write}


def install_community(app, hub, public_url, scopes_for, is_operator):
    bp = Blueprint('comunidad', __name__)
    sign = URLSafeSerializer(app.secret_key, salt='cutgc-comunidad-v1')
    business, shop = BusinessClient(), ShopProvider()
    covers = OrderedDict()
    app.extensions['comunidad_proveedores'] = {'business': business, 'shop': shop}

    @contextmanager
    def space(provider=None, callback=False, image=False):
        if provider and provider not in CALLBACKS:
            raise ErrorDominio('no_encontrado', 'Ese canal no está disponible.', 404)
        with hub._candado_mutacion:
            creator = hub.boveda.leer().get('open_id')
            scope = scopes_for(getattr(g, 'firebase_claims', None), creator).get('cache_scope')
            expected = request.headers.get('X-Corte-Cache-Scope', '')
            if not scope or (not callback and (not image or expected) and (not re.fullmatch('[0-9a-f]{64}', expected)
                                               or not hmac.compare_digest(scope, expected))):
                raise ErrorDominio('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta de TikTok conectada.', 409)
            vault = BovedaNube(str(Path(hub.rutas.secretos) / f'comunidad-{scope}.aesgcm'),
                               os.environ['CORTE_ENCRYPTION_KEY'], 'comunidad/' + scope)
            try:
                yield scope, vault
            except ErrorDominio as exc:
                if provider and not callback and exc.codigo in ('reautorizar', 'reautorizar_tiktok'):
                    data = vault.leer().get(provider, {})
                    data.pop('grant', None)
                    data.pop('tienda', None)
                    vault.mutar(lambda values: values.update({provider: data}))
                    raise _missing() from None
                raise

    def save(vault, name, data):
        vault.mutar(lambda stored: stored.update({name: data}))

    def auth_url(provider, config, state):
        if provider == 'shop':
            return shop.authorization_url(config, state)
        return _business_url(config, public_url + CALLBACKS[provider], state)

    def status(vault):
        stored = vault.leer()
        channels = {key: _rights(key, stored.get(name, {})) for key, name in CHANNELS.items()}
        channels['comentarios']['responder_imagen'] = channels['comentarios']['responder']
        providers = {}
        for name, path in CALLBACKS.items():
            data = stored.get(name, {})
            active = _connected(data.get('grant', {}))
            providers[name] = dict(configurado=bool(data.get('config')), conectado=active,
                                   puede_configurar=is_operator(), redirect_uri=public_url + path,
                                   requiere_tienda=name == 'shop' and active and not data.get('tienda'))
        return {'canales': channels, 'proveedores': providers}

    @bp.get('/api/comunidad/estado')
    def state():
        with space() as (_, vault):
            return jsonify(status(vault))

    @bp.post('/api/comunidad/<provider>/configurar')
    def configure(provider):
        config = _body('app_key', 'app_secret', 'authorization_url')
        with space(provider) as (_, vault):
            if not is_operator():
                raise ErrorDominio('solo_operador', 'La configuración de la aplicación requiere su propietario.', 403)
            if not all(isinstance(v, str) and 0 < len(v) <= limit and v == v.strip() and v.isprintable()
                       for v, limit in ((config['app_key'], 256), (config['app_secret'], 512),
                                        (config['authorization_url'], 4096))):
                raise ErrorDominio('parametros_invalidos', 'Revisa las credenciales y el enlace de TikTok.', 422)
            auth_url(provider, config, 'validacion')
            data = vault.leer().get(provider, {})
            if _connected(data.get('grant', {})):
                raise ErrorDominio('cuenta_conectada', 'Desconecta esta cuenta antes de cambiar sus credenciales.', 409)
            save(vault, provider, {'config': config})
            return jsonify(status(vault))

    @bp.post('/api/comunidad/<provider>/autorizar')
    def authorize(provider):
        _body()
        with space(provider) as (_, vault):
            data = vault.leer().get(provider, {})
            if not data.get('config'):
                raise ErrorDominio('configuracion_pendiente', 'Configura la aplicación de TikTok para este canal.', 409)
            nonce = secrets.token_urlsafe(32)
            url = auth_url(provider, data['config'], nonce)
            actor = getattr(g, 'native_actor', None)
            if actor:
                app.extensions['corte_native'].register_callback(nonce, CALLBACKS[provider], actor['device_id'])
            data['pending'] = {'digest': hashlib.sha256(nonce.encode()).hexdigest(), 'expires': time.time() + 600}
            save(vault, provider, data)
            return jsonify(url=url)

    @bp.post('/api/comunidad/<provider>/desconectar')
    def disconnect(provider):
        _body()
        with space(provider) as (_, vault):
            data = vault.leer().get(provider, {})
            save(vault, provider, {'config': data.get('config')})
            return jsonify(status(vault))

    def callback(provider):
        try:
            with space(provider, callback=True) as (_, vault):
                data = vault.leer().get(provider, {})
                pending = data.get('pending', {})
                states = request.args.getlist('state')
                if (len(states) != 1 or not re.fullmatch(r'[A-Za-z0-9_-]{32,128}', states[0])
                        or pending.get('expires', 0) <= time.time()
                        or not hmac.compare_digest(pending.get('digest', ''), hashlib.sha256(states[0].encode()).hexdigest())):
                    raise ErrorDominio('estado_invalido', 'Inicia de nuevo la conexión desde tu cuenta de CUTGC.', 400)
                del data['pending']
                save(vault, provider, data)
                codes = request.args.getlist('code') + request.args.getlist('auth_code')
                if 'error' in request.args or len(codes) != 1 or not 0 < len(codes[0]) <= 4096:
                    raise ErrorDominio('permiso_pendiente', 'TikTok no completó la autorización del canal.', 400)
                conf = data['config']
                if provider == 'shop':
                    grant = shop.exchange(conf, codes[0])
                else:
                    raw = business.exchange(conf['app_key'], conf['app_secret'], codes[0], public_url + CALLBACKS[provider])
                    permissions = business.verify_scopes(conf['app_key'], raw['access_token'], raw['open_id'])
                    grant = _business_grant(raw, permissions)
                save(vault, provider, {'config': conf, 'grant': grant, 'binding': secrets.token_hex(16)})
            title, msg, code = 'Cuenta conectada', 'Regresa a Comunidad en CUTGC para ver los permisos concedidos.', 200
        except ErrorDominio as exc:
            title, msg, code = 'Revisa la conexión', exc.mensaje, exc.http
        return Response(pagina_estado(title, msg, correcto=code == 200), status=code, mimetype='text/html')

    for name, path in CALLBACKS.items():
        bp.add_url_rule(path, 'oauth_' + name, callback, defaults={'provider': name})

    def usable(vault, provider):
        data = vault.leer().get(provider, {})
        grant = data.get('grant', {})
        if not _connected(grant):
            raise _missing()
        if grant['access_expira_at'] <= time.time() + 60:
            conf = data['config']
            if provider == 'shop':
                new = shop.refresh(conf, grant)
            else:
                raw = business.refresh(conf['app_key'], conf['app_secret'], grant['refresh_token'])
                if raw['open_id'] != grant['open_id']:
                    raise _missing()
                # The OAuth reply carries the permissions effectively granted on renewal.
                renewed_scopes = raw.get('scope', [])
                if isinstance(renewed_scopes, str):
                    renewed_scopes = [s.strip() for s in renewed_scopes.split(',') if s.strip()]
                new = _business_grant(raw, renewed_scopes)
            if new['open_id'] != grant['open_id']:
                raise _missing()
            data['grant'] = new
            save(vault, provider, data)
        return data

    @bp.route('/api/comunidad/shop/tiendas', methods=['GET'])
    @bp.route('/api/comunidad/shop/tienda', methods=['POST'])
    def stores():
        with space('shop') as (_, vault):
            data = usable(vault, 'shop')
            rows = shop.shops(data['config'], data['grant'])
            if request.method == 'GET':
                return jsonify(items=[{k: row[k] for k in ('id', 'nombre', 'region')} for row in rows])
            choice = _body('id')['id']
            row = next((row for row in rows if row['id'] == choice), None)
            if row is None:
                raise ErrorDominio('tienda_invalida', 'Elige una tienda autorizada por TikTok.', 422)
            data.update(tienda=row['cipher'], binding=secrets.token_hex(16))
            save(vault, 'shop', data)
            return jsonify(status(vault))

    def unpack(ticket, context):
        try:
            if not isinstance(ticket, str) or not 1 <= len(ticket) <= 8192:
                raise ValueError
            pair = sign.loads(ticket)
            if not isinstance(pair, list) or len(pair) != 2 or pair[0] != context or not isinstance(pair[1], str):
                raise ValueError
            return pair[1]
        except (BadData, ValueError, TypeError):
            raise ErrorDominio('cuenta_cambio_sin_aplicar', 'Actualiza la bandeja antes de continuar.', 409) from None

    def remember_image(ticket, url):
        if not isinstance(url, str) or len(url) > 8192 or not url.startswith(('https://', 'http://')):
            return None
        # TikTok can still return an HTTP URL. The proxy only uses verified HTTPS CDNs.
        url = 'https://' + url.split('://', 1)[1]
        if not url_permitida(url):
            return None
        covers[ticket] = (time.monotonic() + 900, url)
        covers.move_to_end(ticket)
        if len(covers) > 2048:
            covers.popitem(last=False)
        return url

    @bp.get('/api/comunidad/videos/<ticket>/portada')
    def video_cover(ticket):
        with space('business', image=True) as (scope, vault):
            data = usable(vault, 'business')
            if not _rights('comentarios', data)['leer']:
                raise ErrorDominio('sin_permiso_tiktok', 'Conecta la cuenta con permiso para leer comentarios.', 403)
            video_id = unpack(ticket, [scope, data['binding'], 'comentarios'])
            # The immutable TikTok post ID is present in the granted Business
            # account. Only read its isolated Display image in the current hub.
            for size in ('md', None):
                local = hub.imagenes.servir('v', video_id, None, size, solo_cache=True)
                if local.status == 200 and local.archivo:
                    headers = dict(local.cabeceras)
                    try:
                        result = send_file(local.archivo, mimetype=headers['Content-Type'], conditional=False, etag=False)
                    except FileNotFoundError:
                        continue
                    if 'ETag' in headers:
                        result.headers['ETag'] = headers['ETag']
                    result.headers.update({'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})
                    return result
            entry = covers.get(ticket)
            if entry and entry[0] > time.monotonic():
                url = entry[1]
            else:
                grant = data['grant']
                url = remember_image(ticket, business.video_cover(grant['access_token'], grant['open_id'], video_id))
        if not url:
            raise ErrorDominio('sin_portada', 'TikTok no ofrece una portada para este video.', 404)
        return image_response(url)

    @bp.get('/api/comunidad/imagenes/<ticket>')
    def comment_image(ticket):
        with space('business', image=True) as (scope, vault):
            data = usable(vault, 'business')
            if not _rights('comentarios', data)['leer']:
                raise ErrorDominio('sin_permiso_tiktok', 'Conecta la cuenta con permiso para leer comentarios.', 403)
            video, comment = json.loads(unpack(ticket, [scope, data['binding'], 'imagen_comentario']))
            entry = covers.get(ticket)
            if entry and entry[0] > time.monotonic():
                url = entry[1]
            else:
                grant = data['grant']
                url = remember_image(ticket, business.comment_image(grant['access_token'], grant['open_id'], video, comment))
        if not url:
            raise ErrorDominio('imagen_no_disponible', 'La foto del comentario ya no está disponible.', 404)
        return comment_image_response(url)

    @bp.post('/api/comunidad/comentarios/hilos/<thread>/mensajes/foto')
    def reply_photo(thread):
        with space('business') as (scope, vault):
            data = usable(vault, 'business')
            if not _rights('comentarios', data)['responder']:
                raise ErrorDominio('sin_permiso_tiktok', 'Conecta la cuenta con permiso para responder comentarios.', 403)
            context = [scope, data['binding'], 'comentarios']
            video = unpack(thread, context)
            body = _body('comentario_id', 'solicitud_id', 'imagen')
            parent = unpack(body['comentario_id'], [*context, video])
            attempt, image = community_images.image_request(body)
            args = (data['grant']['access_token'], data['grant']['open_id'])
            community_images.publish_once(Path(hub.rutas.secretos) / 'comunidad-envios-foto.sqlite',
                                          data['binding'], scope, attempt, video, parent, image,
                                          lambda: business.upload_comment_image(*args, image),
                                          lambda uploaded: business.reply_with_image(*args, video, parent, uploaded))
        return jsonify(ok=True)

    @bp.get('/api/comunidad/<channel>/hilos', defaults={'thread': None})
    @bp.route('/api/comunidad/<channel>/hilos/<thread>/mensajes', methods=['GET', 'POST'])
    def inbox(channel, thread):
        provider = CHANNELS.get(channel)
        if not provider:
            raise ErrorDominio('no_encontrado', 'Ese canal no está disponible.', 404)
        with space(provider) as (scope, vault):
            data = usable(vault, provider)
            rights = _rights(channel, data)
            write = request.method == 'POST'
            if not rights['responder' if write else 'leer']:
                raise ErrorDominio('sin_permiso_tiktok', 'Conecta la cuenta con los permisos indicados para este canal.', 403)
            context = [scope, data['binding'], channel]
            thread_id = unpack(thread, context) if thread else None
            message_context = [*context, thread_id]
            grant = data['grant']
            args = (data['config'], grant, data['tienda']) if provider == 'shop' else (grant['access_token'], grant['open_id'])
            if write:
                body = _body('texto', 'comentario_id') if channel == 'comentarios' else _body('texto')
                if channel == 'comentarios':
                    parent = unpack(body['comentario_id'], message_context)
                    business.reply_comment(*args, thread_id, parent, body['texto'])
                elif provider == 'shop':
                    shop.reply(*args, thread_id, body['texto'])
                else:
                    business.send_message(*args, thread_id, body['texto'])
                return jsonify(ok=True)
            parent_ticket = request.args.get('comentario_id')
            if parent_ticket and (not thread or channel != 'comentarios'):
                raise ErrorDominio('parametros_invalidos', 'Selecciona un comentario del video.', 422)
            parent = unpack(parent_ticket, message_context) if parent_ticket else None
            cursor_context = [*message_context, parent, 'cursor']
            cursor_ticket = request.args.get('cursor')
            cursor = unpack(cursor_ticket, cursor_context) if cursor_ticket else None
            if channel == 'comentarios':
                if parent:
                    page = business.replies(*args, thread_id, parent, cursor)
                elif thread:
                    page = business.comments(*args, thread_id, cursor)
                else:
                    page = business.videos(*args, cursor)
            else:
                client = shop if provider == 'shop' else business
                page = client.messages(*args, thread_id, cursor) if thread else client.conversations(*args, cursor)
            items = []
            for row in page['items']:
                item = {k: row[k] for k in ('id', 'titulo', 'texto', 'autor', 'fecha', 'respuestas', 'propio',
                                            'puede_responder', 'tipo', 'comentarios') if k in row}
                item['id'] = sign.dumps([message_context if thread else context, str(item['id'])])
                if channel == 'comentarios' and not thread:
                    ticket = item['id']
                    url = remember_image(ticket, row.get('thumbnail_url'))
                    available = url or isinstance(hub.imagenes.ruta_original('v', str(row['id'])), str)
                    item['portada_url'] = f'/api/comunidad/videos/{ticket}/portada' if available else None
                elif channel == 'comentarios' and row.get('image_url'):
                    ref = json.dumps([thread_id, str(row['id'])], separators=(',', ':'))
                    ticket = sign.dumps([[scope, data['binding'], 'imagen_comentario'], ref])
                    if remember_image(ticket, row['image_url']):
                        item['imagen_url'] = f'/api/comunidad/imagenes/{ticket}'
                item['titulo'] = item.get('titulo') or item.get('autor') or ''
                item.setdefault('texto', '')
                items.append(item)
            next_cursor = sign.dumps([cursor_context, str(page['cursor'])]) if page.get('cursor') is not None else None
            return jsonify(items=items, cursor=next_cursor, has_more=next_cursor is not None)

    @bp.errorhandler(ErrorDominio)
    def provider_error(exc):
        # Upstream token expiry must never sign the user out of CUTGC.
        if exc.http == 401:
            exc = _missing()
        respuesta = jsonify(error={'codigo': exc.codigo, 'mensaje': exc.mensaje})
        if exc.reintentar_en_s is not None:
            respuesta.headers['Retry-After'] = str(exc.reintentar_en_s)
        return respuesta, exc.http

    app.register_blueprint(bp)
