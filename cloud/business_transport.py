"""Transporte HTTP para la API for Business de TikTok v1.3."""
from __future__ import annotations

from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import http.client
import json
import math
import secrets
from urllib.parse import urlencode

from creatorhub.errores import ErrorDominio


_HOST = 'business-api.tiktok.com'
_BASE = '/open_api/v1.3/'
_MAX_RESPONSE = 4 * 1024 * 1024


def _unavailable(write: bool = False) -> ErrorDominio:
    if write:
        return ErrorDominio('envio_sin_confirmar', 'TikTok no confirmó el envío. Revisa la conversación antes de volver a responder.', http=503)
    return ErrorDominio('proveedor_no_disponible', 'TikTok no devolvió una respuesta válida.', http=502)


def segundos_reintento(valor: str | None) -> int | None:
    if not isinstance(valor, str) or not valor or len(valor) > 64:
        return None
    if valor.isascii() and valor.isdecimal():
        return int(valor) if len(valor) <= 9 else None
    try:
        fecha = parsedate_to_datetime(valor)
        if fecha.tzinfo is not None:
            return max(0, math.ceil((fecha - datetime.now(timezone.utc)).total_seconds()))
    except (ValueError, TypeError, OverflowError):
        pass
    return None


def _transport(method: str, path: str, headers: dict, body: bytes | None) -> tuple[int, bytes, str | None]:
    # Host fijo. Nunca se reenvían credenciales siguiendo redirecciones.
    connection = http.client.HTTPSConnection(_HOST, timeout=12)
    try:
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        return response.status, response.read(_MAX_RESPONSE + 1), response.getheader('Retry-After')
    finally:
        connection.close()


class BusinessTransport:
    def __init__(self, transport=_transport):
        self._transport = transport

    def _call(self, path: str, params: dict, *, token: str | None = None,
              post: bool = False, write: bool = False, image_file: tuple[str, bytes] | None = None) -> dict:
        headers = {'Accept': 'application/json'}
        if token is not None:
            headers['Access-Token'] = token
        body = None
        resource = _BASE + path
        if image_file is not None:
            mime, image = image_file
            boundary = secrets.token_hex(24)
            extension = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp'}[mime]
            headers['Content-Type'] = f'multipart/form-data; boundary={boundary}'
            # Los únicos campos admitidos por esta operación son business_id e image_file.
            body = (f'--{boundary}\r\nContent-Disposition: form-data; name="business_id"\r\n\r\n'
                    f'{params["business_id"]}\r\n--{boundary}\r\n'
                    f'Content-Disposition: form-data; name="image_file"; filename="foto.{extension}"\r\n'
                    f'Content-Type: {mime}\r\n\r\n').encode('utf-8') + image + f'\r\n--{boundary}--\r\n'.encode()
        elif post:
            headers['Content-Type'] = 'application/json'
            body = json.dumps(params).encode('utf-8')
        else:
            resource += '?' + urlencode({k: v for k, v in params.items() if v is not None})
        try:
            status, raw, *metadata = self._transport('POST' if post else 'GET', resource, headers, body)
        except (OSError, http.client.HTTPException):
            raise _unavailable(write) from None
        if status == 429:
            raise ErrorDominio('limite', 'TikTok alcanzó el límite de solicitudes. Inténtalo más tarde.', http=429,
                               reintentar_en_s=segundos_reintento(metadata[0]) if metadata else None)
        if status == 403:
            raise ErrorDominio('sin_permiso_tiktok', 'TikTok rechazó la autorización de esta operación.', http=403)
        if status == 401:
            raise ErrorDominio('reautorizar_tiktok', 'Vuelve a autorizar la conexión con TikTok.', http=409)
        if status >= 500 or len(raw) > _MAX_RESPONSE:
            raise _unavailable(write)
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeError):
            raise _unavailable(write) from None
        if not isinstance(result, dict) or type(result.get('code')) is not int:
            raise _unavailable(write)
        code = result['code']
        # La API también devuelve códigos de rechazo dentro de HTTP 200.
        if code == 40001:
            raise ErrorDominio('sin_permiso_tiktok', 'Esta cuenta no tiene permiso para la operación.', http=403)
        if code in (40102, 40103, 40104, 40105, 40107):
            raise ErrorDominio('reautorizar_tiktok', 'Vuelve a autorizar la conexión con TikTok.', http=409)
        if code == 40100:
            raise ErrorDominio('limite', 'TikTok alcanzó el límite de solicitudes. Inténtalo más tarde.', http=429,
                               reintentar_en_s=segundos_reintento(metadata[0]) if metadata else None)
        if code in (50000, 50002):
            raise _unavailable(write)
        if code or not 200 <= status < 300:
            # El mensaje de error remoto podría repetir texto privado o valores de OAuth.
            raise ErrorDominio('tiktok_rechazo', 'TikTok rechazó la solicitud.', http=400,
                               detalle={'codigo_tiktok': code})
        if not isinstance(result.get('data'), dict):
            raise _unavailable(write)
        return result['data']
