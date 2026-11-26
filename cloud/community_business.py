"""Cliente de Accounts y Business Messaging de TikTok para la cuenta que autorizó CUTGC."""
from __future__ import annotations

import json
import re
from typing import Any

from cloud.business_transport import BusinessTransport, _unavailable
from creatorhub.errores import ErrorDominio


def _invalid() -> ErrorDominio:
    return ErrorDominio('parametros_invalidos', 'Revisa los datos de la solicitud.', http=422)


def _cursor(value: Any) -> str:
    if not re.fullmatch(r'[0-9]{1,20}', str(value)):
        raise _invalid()
    return str(value)


def _next_cursor(data: dict) -> str | None:
    if not isinstance(data.get('has_more'), bool):
        raise _unavailable()
    if not data['has_more']:
        return None
    cursor = data.get('cursor')
    if not re.fullmatch(r'[0-9]{1,20}', str(cursor)):
        raise _unavailable()
    return str(cursor)


def _rows(data: dict, key: str, id_key: str) -> list[dict]:
    rows = data.get(key)
    if not isinstance(rows, list):
        raise _unavailable()
    if any(not isinstance(row, dict) or not isinstance(row.get(id_key), str) or not row[id_key] for row in rows):
        raise _unavailable()
    return rows


def _number(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return 0


def _page(items: list, cursor: str | None) -> dict:
    return {'items': items, 'cursor': cursor, 'has_more': cursor is not None}


def _text(value: str, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ErrorDominio('parametros_invalidos', f'Escribe una respuesta de hasta {limit} caracteres.', http=422)
    return value


class BusinessClient(BusinessTransport):

    def _tokens(self, path: str, params: dict) -> dict:
        data = self._call(path, params, post=True)
        if any(not isinstance(data.get(k), str) or not data[k] for k in ('access_token', 'refresh_token', 'open_id')):
            raise _unavailable()
        if not isinstance(data.get('scope'), str):
            raise _unavailable()
        if any(type(data.get(k)) is not int or data[k] <= 0 for k in ('expires_in', 'refresh_token_expires_in')):
            raise _unavailable()
        return {k: data[k] for k in ('access_token', 'refresh_token', 'open_id', 'scope', 'expires_in', 'refresh_token_expires_in')}

    def exchange(self, client_id: str, client_secret: str, auth_code: str, redirect_uri: str) -> dict:
        return self._tokens('tt_user/oauth2/token/', {
            'client_id': client_id, 'client_secret': client_secret, 'grant_type': 'authorization_code',
            'auth_code': auth_code, 'redirect_uri': redirect_uri,
        })

    def refresh(self, client_id: str, client_secret: str, refresh_token: str) -> dict:
        return self._tokens('tt_user/oauth2/refresh_token/', {
            'client_id': client_id, 'client_secret': client_secret, 'grant_type': 'refresh_token',
            'refresh_token': refresh_token,
        })

    def verify_scopes(self, client_id: str, access_token: str, business_id: str | None = None) -> list[str]:
        data = self._call('tt_user/token_info/get/', {'app_id': client_id, 'access_token': access_token}, post=True)
        if data.get('app_id') != client_id or (business_id is not None and data.get('creator_id') != business_id):
            raise ErrorDominio('cuenta_distinta', 'TikTok devolvió otra aplicación o cuenta.', http=409)
        if not isinstance(data.get('scope'), str):
            raise _unavailable()
        return sorted({value.strip() for value in data['scope'].split(',') if value.strip()})

    def videos(self, token: str, business_id: str, cursor=None) -> dict:
        data = self._call('business/video/list/', {
            'business_id': business_id, 'fields': json.dumps(['item_id', 'caption', 'create_time', 'comments', 'thumbnail_url']),
            'max_count': 20, 'cursor': _cursor(cursor) if cursor is not None else None,
        }, token=token)
        items = [{'id': row['item_id'], 'titulo': row.get('caption') or f"Publicación {row['item_id']}",
                  'texto': row.get('caption') or '', 'fecha': _number(row.get('create_time')),
                  'comentarios': _number(row.get('comments')), 'thumbnail_url': row.get('thumbnail_url')}
                 for row in _rows(data, 'videos', 'item_id')]
        return _page(items, _next_cursor(data))

    def video_cover(self, token: str, business_id: str, video_id: str):
        data = self._call('business/video/list/', {
            'business_id': business_id, 'fields': json.dumps(['item_id', 'thumbnail_url']),
            'filters': json.dumps({'video_ids': [video_id]}),
        }, token=token)
        return next((v.get('thumbnail_url') for v in _rows(data, 'videos', 'item_id') if v['item_id'] == video_id), None)

    def _comments(self, path: str, token: str, params: dict, cursor) -> dict:
        data = self._call(path, {**params, 'max_count': 20, 'cursor': _cursor(cursor) if cursor is not None else None},
                          token=token)
        items = [{'id': row['comment_id'], 'texto': row.get('text') or '', 'autor': row.get('display_name') or row.get('username') or '',
                  'propio': row.get('owner') is True, 'fecha': _number(row.get('create_time')),
                  'respuestas': _number(row.get('replies')), 'padre_id': row.get('parent_comment_id'),
                  'image_url': row.get('image_url'),
                  'tipo': 'IMAGE' if row.get('image_url') else 'TEXT'} for row in _rows(data, 'comments', 'comment_id')]
        return _page(items, _next_cursor(data))

    def comments(self, token: str, business_id: str, video_id: str, cursor=None) -> dict:
        return self._comments('business/comment/list/', token, {'business_id': business_id, 'video_id': video_id}, cursor)

    def comment_image(self, token: str, business_id: str, video_id: str, comment_id: str):
        # comment_ids también admite los ID de respuestas al comentario.
        data = self._call('business/comment/list/', {
            'business_id': business_id, 'video_id': video_id, 'comment_ids': json.dumps([comment_id]),
        }, token=token)
        return next((row.get('image_url') for row in _rows(data, 'comments', 'comment_id')
                     if row['comment_id'] == comment_id), None)

    def replies(self, token: str, business_id: str, video_id: str, comment_id: str, cursor=None) -> dict:
        return self._comments('business/comment/reply/list/', token, {
            'business_id': business_id, 'video_id': video_id, 'comment_id': comment_id,
        }, cursor)

    def conversations(self, token: str, business_id: str, cursor=None) -> dict:
        # TikTok pagina solicitudes y chats aceptados por separado.
        positions = ['0', '0'] if cursor is None else str(cursor).split('.')
        if len(positions) != 2 or any(not re.fullmatch(r'x|[0-9]{1,20}', p) for p in positions):
            raise _invalid()
        items: dict[str, dict] = {}
        for index, kind in enumerate(('SINGLE', 'STRANGER')):
            if positions[index] == 'x':
                continue
            data = self._call('business/message/conversation/list/', {
                'business_id': business_id, 'conversation_type': kind, 'cursor': positions[index], 'limit': 20,
            }, token=token)
            for row in _rows(data, 'conversations', 'conversation_id'):
                cid = row['conversation_id']
                title = 'Solicitud de mensaje' if kind == 'STRANGER' else 'Conversación'
                items[cid] = {'id': cid, 'titulo': title, 'tipo': kind, 'fecha': _number(row.get('update_time')) // 1000}
            positions[index] = _next_cursor(data) or 'x'
        merged = sorted(items.values(), key=lambda item: item['fecha'], reverse=True)
        return _page(merged, '.'.join(positions) if positions != ['x', 'x'] else None)

    def messages(self, token: str, business_id: str, conversation_id: str, cursor=None) -> dict:
        if cursor is not None:
            raise _invalid()
        data = self._call('business/message/content/list/', {
            'business_id': business_id, 'conversation_id': conversation_id,
        }, token=token)
        items = []
        rows = sorted(_rows(data, 'messages', 'message_id'), key=lambda row: _number(row.get('timestamp')))
        for row in rows:
            sender = row.get('from_user') or {}
            text = row.get('text') or {}
            if not isinstance(sender, dict) or not isinstance(text, dict):
                raise _unavailable()
            items.append({'id': row['message_id'], 'texto': text.get('body') or '', 'autor': row.get('sender') or '',
                          'propio': sender.get('id') == business_id, 'fecha': _number(row.get('timestamp')) // 1000,
                          'tipo': row.get('message_type') or 'OTHER'})
        return _page(items, None)

    def reply_comment(self, token: str, business_id: str, video_id: str, comment_id: str, text: str) -> dict:
        return self._reply(token, business_id, video_id, comment_id, {'text': _text(text, 1200)})

    def upload_comment_image(self, token: str, business_id: str, image) -> dict:
        data = self._call('business/comment/image/upload/', {'business_id': business_id}, token=token,
                          post=True, image_file=(image.mime, image.datos))
        uri, width, height = data.get('image_uri'), data.get('width'), data.get('height')
        if (not isinstance(uri, str) or not 0 < len(uri) <= 4096 or not uri.isprintable()
                or type(width) is not int or type(height) is not int or min(width, height) < 360
                or min(width, height) > 1080 or max(width, height) > 1920):
            raise _unavailable()
        return {'image_uri': uri, 'image_width': width, 'image_height': height}

    def reply_with_image(self, token: str, business_id: str, video_id: str, comment_id: str, uploaded: dict) -> dict:
        return self._reply(token, business_id, video_id, comment_id, uploaded)

    def _reply(self, token: str, business_id: str, video_id: str, comment_id: str, content: dict) -> dict:
        data = self._call('business/comment/reply/create/', {
            'business_id': business_id, 'video_id': video_id, 'comment_id': comment_id, **content,
        }, token=token, post=True, write=True)
        if not isinstance(data.get('comment_id'), str) or not data['comment_id']:
            raise _unavailable(True)
        return {'id': data['comment_id']}

    def send_message(self, token: str, business_id: str, conversation_id: str, text: str) -> dict:
        data = self._call('business/message/send/', {
            'business_id': business_id, 'recipient_type': 'CONVERSATION', 'recipient': conversation_id,
            'message_type': 'TEXT', 'text': {'body': _text(text, 6000)},
        }, token=token, post=True, write=True)
        message = data.get('message')
        if not isinstance(message, dict) or not isinstance(message.get('message_id'), str) or not message['message_id']:
            raise _unavailable(True)
        return {'id': message['message_id']}
