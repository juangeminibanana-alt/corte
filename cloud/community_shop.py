"""TikTok Shop Seller Open API para la bandeja de compradores.

La capa de rutas conserva el grant por propietario y selecciona el cipher obtenido
de Get Authorized Shops. Un envío se intenta una sola vez.
"""
from __future__ import annotations

import json
import re
import time
from urllib.parse import parse_qs, urlencode, urlsplit

from cloud.business_transport import segundos_reintento
from creatorhub.errores import ErrorDominio, ErrorRed, ErrorTimeoutLectura
from creatorhub.tiktok.cliente import API, AUTH, P_REFRESH, P_TOKEN
from creatorhub.tiktok.firma import generar_firma, serializar_cuerpo
from creatorhub.tiktok.transporte import TransporteHttps


CUSTOMER_SCOPE = 'seller.customer_service'
SHOP_SCOPES = frozenset({'seller.authorization.info', 'seller.fs.order&fufillment.management'})
SHOPS = '/authorization/202309/shops'
CONVERSATIONS = '/customer_service/202309/conversations'
SEND = '/customer_service/202606/conversations'


def _invalid(message: str) -> ErrorDominio:
    return ErrorDominio('parametros_invalidos', message, 422)


def _incomplete() -> ErrorDominio:
    return ErrorDominio('tiktok_no_disponible', 'TikTok Shop devolvió una respuesta incompleta.', 502)


def _uncertain() -> ErrorDominio:
    return ErrorDominio('envio_sin_confirmar',
                        'TikTok Shop no confirmó el envío. Revisa la conversación antes de volver a responder.', 502)


def _seller(grant: dict) -> None:
    if type(grant.get('user_type')) is not int or grant['user_type'] != 0:
        raise ErrorDominio('cuenta_no_vendedora', 'Autoriza una cuenta de vendedor en TikTok Shop.', 403)


def _permissions(scopes: list) -> None:
    if CUSTOMER_SCOPE not in scopes:
        raise ErrorDominio('sin_permiso_tiktok', 'Autoriza la atención al comprador en TikTok Shop.', 403)
    if SHOP_SCOPES.isdisjoint(scopes):
        raise ErrorDominio('sin_permiso_tiktok', 'Autoriza la consulta de las tiendas vinculadas en TikTok Shop.', 403)


def _conversation_id(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{1,32}', value):
        raise _invalid('Elige una conversación válida de TikTok Shop.')
    return value


def _page_query(size: int, cursor: str | None) -> dict:
    params = {'page_size': size, 'locale': 'es-MX'}
    if cursor:
        if not isinstance(cursor, str) or len(cursor) > 4096:
            raise _invalid('El cursor de TikTok Shop es inválido.')
        params['page_token'] = cursor
    return params


def _rows(data: dict, key: str) -> list:
    value = data.get(key)
    if not isinstance(value, list) or not all(isinstance(row, dict) for row in value):
        raise _incomplete()
    return value


def _page(data: dict, items: list) -> dict:
    token = data.get('next_page_token') or None
    if token is not None and not isinstance(token, str):
        raise _incomplete()
    return {'items': items, 'cursor': token, 'has_more': bool(token)}


def _message_text(message: dict) -> str:
    if message.get('is_visible') is False:
        return 'Mensaje oculto en TikTok Shop.'
    if message.get('type') == 'TEXT':
        try:
            payload = json.loads(message.get('content') or '{}')
        except (TypeError, ValueError):
            payload = None
        if isinstance(payload, dict) and isinstance(payload.get('content'), str):
            return payload['content']
    if isinstance(message.get('plaintext'), str) and message['plaintext']:
        return message['plaintext']
    return 'Ver este mensaje en Seller Center.' if message else ''


class ShopProvider:
    def __init__(self, transport=None, now=time.time):
        self.transport = transport if transport is not None else TransporteHttps()
        self.now = now

    @staticmethod
    def authorization_url(config: dict, state: str) -> str:
        try:
            url = urlsplit(config.get('authorization_url') or '')
            values = parse_qs(url.query, keep_blank_values=True, max_num_fields=12)
        except (ValueError, TypeError):
            raise _invalid('Revisa el enlace de autorización Seller del Partner Center.') from None
        service = values.get('service_id', [])
        if (url.scheme != 'https' or not re.fullmatch(r'services(?:\.[a-z]{2,4})?\.tiktokshop\.com', url.netloc)
                or url.path.rstrip('/') != '/open/authorize' or url.fragment or len(service) != 1
                or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', service[0])):
            raise _invalid('Pega el enlace de autorización Seller que incluye el identificador del servicio.')
        if not isinstance(state, str) or not state:
            raise _invalid('Vuelve a iniciar la autorización de la tienda.')
        return f'https://{url.netloc}/open/authorize?' + urlencode({'service_id': service[0], 'state': state})

    def _request(self, method, url, headers, body=None):
        try:
            status, response = self.transport.manejar(method, url, headers, body)
        except ErrorTimeoutLectura:
            if method == 'POST':
                raise _uncertain() from None
            raise ErrorDominio('tiktok_no_disponible', 'TikTok Shop no respondió a tiempo.', 503) from None
        except ErrorRed:
            raise ErrorDominio('sin_internet', 'No se pudo conectar con TikTok Shop.', 503) from None
        code = response.get('code') if isinstance(response, dict) else None
        if status == 429 or code == 45101004:
            cabeceras = getattr(self.transport, 'cabeceras_respuesta', lambda: {})()
            raise ErrorDominio('limite_tiktok', 'TikTok Shop alcanzó el límite de solicitudes.', 429,
                               reintentar_en_s=segundos_reintento(cabeceras.get('retry-after')))
        if code == 105005 or status == 403:
            raise ErrorDominio('sin_permiso_tiktok', 'TikTok Shop denegó el acceso a esta función.', 403)
        if code in (105001, 105002) or status == 401:
            raise ErrorDominio('reautorizar', 'Renueva la conexión con el vendedor de TikTok Shop.', 401)
        if code == 45101003 or status == 404:
            raise ErrorDominio('no_encontrado', 'TikTok Shop no encontró el recurso solicitado.', 404)
        if not isinstance(response, dict) or status >= 500 or code is None:
            raise _uncertain() if method == 'POST' else _incomplete()
        if status < 200 or status >= 300 or code != 0:
            raise ErrorDominio('tiktok_rechazo', 'TikTok Shop rechazó la solicitud.', 422)
        data = response.get('data')
        if not isinstance(data, dict):
            raise _uncertain() if method == 'POST' else _incomplete()
        return data

    def _tokens(self, config: dict, path: str, params: dict, previous: dict | None = None) -> dict:
        if not config.get('app_key') or not config.get('app_secret'):
            raise _invalid('Configura la aplicación Seller de TikTok Shop.')
        query = urlencode({'app_key': config['app_key'], 'app_secret': config['app_secret'], **params})
        data = self._request('GET', f'{AUTH}{path}?{query}', {})
        _seller(data)
        if not all(isinstance(data.get(k), str) and data[k] for k in ('access_token', 'refresh_token', 'open_id')):
            raise _incomplete()
        if previous is not None and previous.get('open_id') != data['open_id']:
            raise ErrorDominio('cuenta_distinta', 'TikTok Shop renovó una cuenta de vendedor distinta.', 409)
        now = int(self.now())
        for key in ('access_token_expire_in', 'refresh_token_expire_in'):
            if type(data.get(key)) is not int or data[key] <= now:
                raise _incomplete()
        scopes = data.get('granted_scopes')
        if not isinstance(scopes, list) or not all(isinstance(s, str) for s in scopes):
            raise _incomplete()
        _permissions(scopes)
        return {**{k: data[k] for k in ('access_token', 'refresh_token', 'open_id', 'user_type')},
                'access_expira_at': data['access_token_expire_in'], 'refresh_expira_at': data['refresh_token_expire_in'],
                'granted_scopes': scopes}

    def exchange(self, config: dict, code: str) -> dict:
        if not isinstance(code, str) or not code or len(code) > 4096:
            raise _invalid('Falta el código de autorización de TikTok Shop.')
        return self._tokens(config, P_TOKEN, {'grant_type': 'authorized_code', 'auth_code': code})

    def refresh(self, config: dict, grant: dict) -> dict:
        _seller(grant)
        if not grant.get('refresh_token') or grant.get('refresh_expira_at', 0) <= self.now():
            raise ErrorDominio('reautorizar', 'Vuelve a autorizar la cuenta del vendedor en TikTok Shop.', 401)
        return self._tokens(config, P_REFRESH, {'grant_type': 'refresh_token', 'refresh_token': grant['refresh_token']},
                            previous=grant)

    def _call(self, config, grant, method, path, params=None, shop_cipher=None, body=None):
        _seller(grant)
        _permissions(grant.get('granted_scopes') or [])
        if not grant.get('access_token') or grant.get('access_expira_at', 0) <= self.now():
            raise ErrorDominio('reautorizar', 'Renueva la conexión con el vendedor de TikTok Shop.', 401)
        query = {'app_key': config['app_key'], 'timestamp': int(self.now()), **(params or {})}
        if path != SHOPS:
            if not shop_cipher:
                raise _invalid('Selecciona la tienda autorizada.')
            query['shop_cipher'] = shop_cipher
        encoded = serializar_cuerpo(body)
        query['sign'] = generar_firma(path, query, encoded, config['app_secret'])
        headers = {'content-type': 'application/json', 'x-tts-access-token': grant['access_token']}
        return self._request(method, f'{API}{path}?{urlencode(query)}', headers, encoded)

    def shops(self, config: dict, grant: dict) -> list:
        data = self._call(config, grant, 'GET', SHOPS)
        rows = _rows(data, 'shops')
        if any(not row.get('id') or not row.get('cipher') for row in rows):
            raise _incomplete()
        return [{'id': str(row['id']), 'nombre': row.get('name') or str(row['id']),
                 'region': row.get('region') or '', 'cipher': row['cipher']} for row in rows]

    def conversations(self, config: dict, grant: dict, shop_cipher: str, cursor: str | None = None) -> dict:
        data = self._call(config, grant, 'GET', CONVERSATIONS, _page_query(20, cursor), shop_cipher)
        items = []
        for row in _rows(data, 'conversations'):
            if not row.get('id'):
                raise _incomplete()
            buyer = next((p for p in row.get('participants') or [] if p.get('role') == 'BUYER'), {})
            items.append({'id': str(row['id']), 'titulo': buyer.get('nickname') or 'Comprador',
                          'texto': _message_text(row.get('latest_message') or {}),
                          'puede_responder': row.get('can_send_message') is True})
        return _page(data, items)

    def messages(self, config: dict, grant: dict, shop_cipher: str, conversation_id: str,
                 cursor: str | None = None) -> dict:
        path = f'{CONVERSATIONS}/{_conversation_id(conversation_id)}/messages'
        params = {**_page_query(10, cursor), 'need_plaintext': 'true', 'sort_order': 'DESC'}
        data = self._call(config, grant, 'GET', path, params, shop_cipher)
        items = []
        for row in _rows(data, 'messages'):
            if not row.get('id'):
                raise _incomplete()
            sender = row.get('sender') or {}
            role = sender.get('role')
            title = {'BUYER': 'Comprador', 'SYSTEM': 'TikTok Shop'}.get(role, 'Tienda')
            items.append({'id': str(row['id']), 'titulo': sender.get('nickname') or title, 'texto': _message_text(row)})
        return _page(data, items)

    def reply(self, config: dict, grant: dict, shop_cipher: str, conversation_id: str, text: str) -> dict:
        path = f'{SEND}/{_conversation_id(conversation_id)}/messages'
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            raise _invalid('Escribe un mensaje de hasta 2000 caracteres.')
        content = json.dumps({'content': text}, ensure_ascii=False, separators=(',', ':'))
        data = self._call(config, grant, 'POST', path, shop_cipher=shop_cipher,
                          body={'type': 'TEXT', 'content': content, 'sender_role': 'CUSTOMER_SERVICE'})
        if not data.get('message_id'):
            raise _uncertain()
        return {'id': str(data['message_id'])}
