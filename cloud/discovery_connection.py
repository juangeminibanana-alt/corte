"""Autorización de un anunciante para consultar TikTok Discovery desde CUTGC."""
from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import stat
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlencode

from flask import Blueprint, Response, g, jsonify, redirect, request, session

from cloud.business_transport import BusinessTransport
from creatorhub.errores import ErrorDominio
from creatorhub.nube import BovedaNube
from creatorhub.pagina_estado import pagina_estado


CALLBACK = '/oauth/tendencias'
ENTRY = '/conexion/tendencias'
VIEW = '/#/tendencias?conexion=1'
AUTHORIZATION = 'https://business-api.tiktok.com/portal/auth'
PREFIX = '/api/tendencias/conexion'
ID = re.compile(r'[0-9]{1,32}')
PENDING_SECONDS = 600


def _token(value):
    return isinstance(value, str) and 0 < len(value) <= 4096 and value.isascii() and all('!' <= ch <= '~' for ch in value)


def _id(value):
    return isinstance(value, str) and bool(ID.fullmatch(value))


_secret_lock = threading.Lock()
_secret_cache = None


def _google_json(connection, path, headers):
    try:
        connection.request('GET', path, headers=headers)
        result = connection.getresponse()
        if result.status == 404:
            return None
        if result.status != 200:
            raise ValueError()
        raw = result.read(32769)
        if len(raw) > 32768:
            raise ValueError()
        return json.loads(raw)
    finally:
        connection.close()


def _managed_config():
    """On the managed Firebase backend, read just CUTGC's Discovery application secret."""
    if os.environ.get('CORTE_RUNTIME') == 'vercel-sandbox':
        return None  # Vercel supplies the approved pair in its environment or on the mounted Drive.
    project = os.environ.get('GOOGLE_CLOUD_PROJECT', '')
    if (os.environ.get('CORTE_AUTH_PROVIDER') != 'firebase' or project != os.environ.get('CORTE_FIREBASE_PROJECT_ID')
            or not re.fullmatch(r'[a-z][a-z0-9-]{4,28}[a-z0-9]', project)):
        return None
    global _secret_cache
    with _secret_lock:
        if _secret_cache and _secret_cache[0] == project and time.monotonic() < _secret_cache[1]:
            return _secret_cache[2]
        try:
            import google_crc32c
            identity = _google_json(http.client.HTTPConnection('metadata.google.internal', timeout=3),
                                    '/computeMetadata/v1/instance/service-accounts/default/token',
                                    {'Metadata-Flavor': 'Google'})
            token = identity['access_token']
            if not _token(token):
                raise ValueError()
            result = _google_json(http.client.HTTPSConnection('secretmanager.googleapis.com', timeout=4),
                                 f'/v1/projects/{project}/secrets/corte-tiktok-discovery-app/versions/latest:access',
                                 {'Authorization': 'Bearer ' + token})
            pair = None
            if result is not None:
                payload = result['payload']
                raw = base64.b64decode(payload['data'], validate=True)
                if google_crc32c.value(raw) != int(payload['dataCrc32c']):
                    raise ValueError()
                config = json.loads(raw)
                if not _id(config['app_id']) or not _token(config['app_secret']):
                    raise ValueError()
                pair = config['app_id'], config['app_secret']
        except (OSError, http.client.HTTPException, ValueError, binascii.Error, TypeError, KeyError, RecursionError):
            raise ErrorDominio('configuracion_pendiente', 'CUTGC no pudo leer la configuración privada de TikTok Discovery.', 503) from None
        _secret_cache = project, time.monotonic() + (120 if pair else 15), pair
        return pair


def _app_config(data_dir):
    app_id = os.environ.get('CORTE_TIKTOK_DISCOVERY_APP_ID')
    secret = os.environ.get('CORTE_TIKTOK_DISCOVERY_APP_SECRET')
    if not app_id and not secret:
        path = Path(data_dir) / 'tiktok-discovery.json'
        try:
            fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
            with os.fdopen(fd, 'rb') as stream:
                meta = os.fstat(stream.fileno())
                if (not stat.S_ISREG(meta.st_mode) or meta.st_size > 16384
                        or os.name == 'posix' and meta.st_mode & 0o077):
                    raise ValueError()
                pair = json.loads(stream.read(16385))
            if not isinstance(pair, dict):
                raise ValueError()
            app_id, secret = pair.get('app_id'), pair.get('app_secret')
        except FileNotFoundError:
            return _managed_config()
        except (OSError, ValueError, RecursionError):
            raise ErrorDominio('configuracion_pendiente', 'Revisa la configuración privada de TikTok Discovery en el servidor.', 503) from None
    if not _id(app_id) or not _token(secret):
        raise ErrorDominio('configuracion_pendiente', 'Completa la configuración de TikTok Discovery en el servidor.', 503)
    return app_id, secret


def _json_body(*keys):
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != set(keys):
        raise ErrorDominio('parametros_invalidos', 'Revisa los datos de la solicitud.', 422)
    return body


def _invalid_state():
    return ErrorDominio('estado_invalido', 'Inicia de nuevo la conexión desde el mismo navegador y cuenta de CUTGC.', 400)


class DiscoveryConnection:
    def __init__(self, hub, data_dir, redirect_uri, is_owner, password_owner, client):
        self.hub = hub
        self.data_dir = data_dir
        self.redirect_uri = redirect_uri
        self.is_owner = is_owner
        self.password_owner = password_owner
        self.client = client

    @contextmanager
    def vault(self):
        claims = getattr(g, 'firebase_claims', None) or {}
        uid = claims.get('uid') or claims.get('sub')
        if not uid and self.password_owner and session.get('auth_version'):
            uid = 'password-owner'
        if not isinstance(uid, str) or not uid:
            raise ErrorDominio('sesion_requerida', 'Inicia sesión en CUTGC para conectar TikTok.', 401)
        key = os.environ.get('CORTE_ENCRYPTION_KEY', '')
        if len(key) < 32:
            raise ErrorDominio('configuracion_pendiente', 'Falta configurar el cifrado de las cuentas de anunciante en el servidor.', 503)
        with self.hub._candado_mutacion:
            # The LocalProxy resolves the authorized space before reading its key or directory.
            scope = getattr(g, 'creator_key', 'single')
            identity_provider = 'password' if self.password_owner else 'firebase'
            binding = hashlib.sha256(json.dumps([identity_provider, scope, uid], ensure_ascii=True).encode()).hexdigest()
            vault = BovedaNube(str(Path(self.hub.rutas.secretos) / ('tendencias-' + binding + '.aesgcm')),
                               key, 'tendencias/' + binding)
            yield vault

    def session_binding(self, *, create=False):
        if getattr(g, 'native_actor', None):
            raise ErrorDominio('solo_navegador', 'Abre la conexión de Tendencias en tu navegador.', 403)
        cookie = request.cookies.get('__session')
        if self.password_owner and session.get('auth_version'):
            if create and 'tendencias_sesion' not in session:
                session['tendencias_sesion'] = secrets.token_urlsafe(32)
            cookie = session.get('tendencias_sesion')
        if not cookie:
            raise _invalid_state()
        return hashlib.sha256(cookie.encode()).hexdigest()

    def current_grant(self, vault):
        grant = vault.leer().get('grant')
        if grant:
            return grant
        if self.is_owner():
            advertiser_id = os.environ.get('CORTE_TIKTOK_DISCOVERY_ADVERTISER_ID')
            token = os.environ.get('CORTE_TIKTOK_DISCOVERY_ACCESS_TOKEN')
            if _id(advertiser_id) and _token(token):
                return dict(selected=advertiser_id, advertiser_ids=[advertiser_id], access_token=token)
        return {}

    def status(self, vault):
        grant = self.current_grant(vault)
        selected = grant.get('selected')
        return dict(configurado=bool(_app_config(self.data_dir)), conectado=bool(selected),
                    anunciante_id=selected, anunciantes=grant.get('advertiser_ids', []),
                    requiere_seleccion=bool(grant and not selected), redirect_uri=self.redirect_uri)

    def credentials(self):
        with self.vault() as vault:
            grant = self.current_grant(vault)
            if not grant:
                if not _app_config(self.data_dir):
                    raise ErrorDominio('configuracion_pendiente', 'Falta configurar la aplicación de TikTok Discovery en el servidor.', 409)
                raise ErrorDominio('conexion_tendencias_pendiente', 'Conecta tu cuenta de anunciante en Tendencias.', 409)
            if not grant.get('selected'):
                raise ErrorDominio('anunciante_pendiente', 'Elige una de tus cuentas de anunciante en Tendencias.', 409)
            return grant['selected'], grant['access_token']

    def begin(self):
        with self.vault() as vault:
            session_binding = self.session_binding(create=True)
            pair = _app_config(self.data_dir)
            if not pair:
                raise ErrorDominio('configuracion_pendiente', 'Falta configurar la aplicación de TikTok Discovery en el servidor.', 409)
            state = secrets.token_urlsafe(32)
            pending = dict(digest=hashlib.sha256(state.encode()).hexdigest(), session=session_binding,
                           expires=time.time() + PENDING_SECONDS, app_id=pair[0])
            vault.mutar(lambda data: data.update(pending=pending))
            return AUTHORIZATION + '?' + urlencode(dict(app_id=pair[0], redirect_uri=self.redirect_uri, state=state))

    def complete(self):
        states = request.args.getlist('state')
        if len(states) != 1 or not re.fullmatch(r'[A-Za-z0-9_-]{43}', states[0]):
            raise _invalid_state()
        with self.vault() as vault:
            pending = vault.leer().get('pending') or {}
            if (pending.get('expires', 0) <= time.time()
                    or not hmac.compare_digest(pending['digest'], hashlib.sha256(states[0].encode()).hexdigest())
                    or not hmac.compare_digest(pending['session'], self.session_binding())):
                raise _invalid_state()
            vault.mutar(lambda data: data.pop('pending'))
            # TikTok can include both code and auth_code. The advertiser endpoint consumes auth_code.
            codes = request.args.getlist('auth_code') if 'auth_code' in request.args else request.args.getlist('code')
            if 'error' in request.args or len(codes) != 1 or not _token(codes[0]):
                raise ErrorDominio('permiso_pendiente', 'TikTok no completó la autorización del anunciante.', 400)
            pair = _app_config(self.data_dir)
            if not pair or pair[0] != pending['app_id']:
                raise _invalid_state()
            data = self.client._call('oauth2/access_token/', dict(app_id=pair[0], secret=pair[1], auth_code=codes[0],
                                                                 return_advertiser_ids=True), post=True)
            ids, token = data.get('advertiser_ids'), data.get('access_token')
            if not _token(token) or not isinstance(ids, list) or not all(_id(a) for a in ids):
                raise ErrorDominio('proveedor_no_disponible', 'TikTok devolvió una autorización incompleta.', 502)
            if not ids:
                raise ErrorDominio('sin_anunciantes', 'TikTok no concedió acceso a ninguna cuenta de anunciante.', 403)
            ids = list(dict.fromkeys(ids))
            grant = dict(access_token=token, advertiser_ids=ids, selected=ids[0] if len(ids) == 1 else None)
            # BovedaNube lee sobres Base64 de hasta 1 MiB. Conserva la autorización anterior si no cabe.
            if len(json.dumps(grant)) > 740_000:
                raise ErrorDominio('demasiados_anunciantes', 'Autoriza un grupo más pequeño de cuentas de anunciante.', 422)
            vault.mutar(lambda stored: stored.update(grant=grant))


def install_connection(app, hub, public_url, data_dir, *, is_owner, password_owner=False, client=None):
    connection = DiscoveryConnection(hub, data_dir, public_url.rstrip('/') + CALLBACK, is_owner,
                                     password_owner, client or BusinessTransport())
    bp = Blueprint('conexion_tendencias', __name__)

    @bp.get(ENTRY)
    def entry():
        return redirect(VIEW)

    @bp.get(PREFIX + '/estado')
    def status():
        with connection.vault() as vault:
            return jsonify(connection.status(vault))

    @bp.post(PREFIX + '/autorizar')
    def authorize():
        _json_body()
        return jsonify(url=connection.begin())

    @bp.post(PREFIX + '/elegir')
    def select():
        selected = _json_body('advertiser_id')['advertiser_id']
        with connection.vault() as vault:
            connection.session_binding(create=True)
            grant = vault.leer().get('grant')
            if not _id(selected) or not grant or selected not in grant['advertiser_ids']:
                raise ErrorDominio('anunciante_invalido', 'Elige una de las cuentas de anunciante autorizadas.', 422)
            vault.mutar(lambda data: data['grant'].update(selected=selected))
            return jsonify(connection.status(vault))

    @bp.get(CALLBACK)
    def callback():
        try:
            connection.complete()
        except ErrorDominio as exc:
            return Response(pagina_estado('Conexión de Tendencias', exc.mensaje, enlace=(ENTRY, 'Volver a Tendencias')),
                            status=exc.http, mimetype='text/html')
        return redirect(ENTRY, code=303)

    app.register_blueprint(bp)
    return connection
