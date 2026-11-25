"""Identidad de Google delegada al runtime CUTGC con un archivo privado en tmpfs."""
from __future__ import annotations

import json
import os
import re
import stat
import threading
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path

from google.auth.credentials import Credentials
from google.auth.exceptions import RefreshError

from cloud.ensayo_acceso import MARCADOR, ORIGEN_ESTUDIO

from .storage import MOUNT, require_drive

PROJECT = 'e-book-21589'
PRINCIPAL = f'cutgc-vercel-runtime@{PROJECT}.iam.gserviceaccount.com'
ACCESS_DIR = Path('/dev/shm/cutgc-runtime-wif')
USERINFO = 'https://www.googleapis.com/oauth2/v2/userinfo'


def enabled() -> bool:
    value = os.environ.get('CUTGC_RUNTIME_GOOGLE_WIF', '0')
    production = os.environ.get('CUTGC_WIF_PRODUCCION', '0')
    if value == production == '0':
        return False
    if value != '1' or production not in ('0', '1') or os.environ.get('CORTE_RUNTIME') != 'vercel-sandbox':
        raise ValueError('La identidad delegada requiere un modo explícito del runtime Vercel.')
    if any(os.environ.get(name) for name in (
            'CORTE_FIREBASE_SERVICE_ACCOUNT_JSON', 'CORTE_VERTEX_SERVICE_ACCOUNT_JSON', 'GOOGLE_APPLICATION_CREDENTIALS')):
        raise ValueError('La identidad de Google del runtime es ambigua.')
    if production == '1':
        _production_context()
    elif os.environ.get('CUTGC_ENSAYO_ACCESO') != '1':
        raise ValueError('Selecciona el ensayo de acceso o la identidad de producción.')
    return True


def _production_context():
    expected = {
        'CORTE_PUBLIC_URL': ORIGEN_ESTUDIO, 'CUTGC_WEB_ORIGIN': ORIGEN_ESTUDIO,
        'CUTGC_SANDBOX_NAME': 'cutgc-estudio', 'CUTGC_DRIVE_NAME': 'cutgc-estudio',
        'CORTE_DATA_DIR': str(MOUNT), 'CORTE_VERCEL_DATA_MODE': 'existing', 'CORTE_AUTH_PROVIDER': 'firebase',
        'CORTE_FIREBASE_PROJECT_ID': PROJECT, 'CORTE_IA_VERTEX_PROJECT': PROJECT, 'GOOGLE_CLOUD_PROJECT': PROJECT,
    }
    if (any(os.environ.get(key) != value for key, value in expected.items())
            or any(os.environ.get(key, '0') != '0' for key in (
                'CUTGC_ENSAYO_ACCESO', 'CUTGC_ENSAYO_FRIO', 'CORTE_ALLOW_HTTP', 'CORTE_TRUST_PROXY'))
            or os.environ.get('FIREBASE_AUTH_EMULATOR_HOST')):
        raise ValueError('El contexto de producción no corresponde al estudio configurado.')
    try:
        project = json.loads(os.environ.get('CORTE_FIREBASE_WEB_CONFIG', '{}'))['projectId']
    except (TypeError, ValueError, KeyError):
        raise ValueError('Falta el proyecto del cliente web de Firebase.') from None
    if project != PROJECT:
        raise ValueError('El cliente web de Firebase pertenece a otro proyecto.')
    require_drive(MOUNT)
    if any(os.path.lexists(MOUNT / marker) for marker in (MARCADOR, '.traslado-cutgc')):
        raise ValueError('El Drive contiene un ensayo o un traslado pendiente.')
    _check_tmpfs()


def _check_tmpfs():
    for line in Path('/proc/self/mountinfo').read_text().splitlines():
        fields, tail = line.split(' - ', 1)
        if fields.split()[4] == '/dev/shm' and tail.split()[0] == 'tmpfs':
            return
    raise ValueError('Falta el montaje efímero de la identidad.')


def _read_grant():
    _check_tmpfs()
    uid = os.geteuid()
    dirfd = os.open(ACCESS_DIR, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        directory = os.fstat(dirfd)
        dev = os.stat('/dev/shm', follow_symlinks=False).st_dev
        if (directory.st_uid != uid or stat.S_IMODE(directory.st_mode) != 0o700 or directory.st_dev != dev):
            raise ValueError('El directorio de identidad debe ser privado y efímero.')
        fd = os.open('access.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dirfd)
        with os.fdopen(fd, 'rb') as stream:
            meta = os.fstat(fd)
            if (not stat.S_ISREG(meta.st_mode) or meta.st_uid != uid or stat.S_IMODE(meta.st_mode) != 0o600
                    or meta.st_nlink != 1 or meta.st_dev != dev or not 1 <= meta.st_size <= 8192):
                raise ValueError('La identidad temporal requiere un archivo privado.')
            data = stream.read(8193)
        if len(data) > 8192:
            raise ValueError('Archivo de identidad demasiado largo.')
        record = json.loads(data)
        if not isinstance(record, dict) or set(record) != {'token', 'expiry', 'service_account'}:
            raise ValueError('Formato de identidad inesperado.')
        token, stamp = record['token'], record['expiry']
        if (record['service_account'] != PRINCIPAL or not isinstance(token, str)
                or not re.fullmatch(r'[A-Za-z0-9._~+/=-]{16,4096}', token)
                or not isinstance(stamp, str)
                or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z', stamp)):
            raise ValueError('Identidad delegada inesperada.')
        return token, datetime.fromisoformat(stamp)
    finally:
        os.close(dirfd)


def principal_verificado(token: str) -> bool:
    """Google identifica al poseedor del access token. El token nunca va en una URL."""
    import requests

    with requests.Session() as session:
        session.trust_env = False
        with session.get(USERINFO, headers={'Authorization': 'Bearer ' + token, 'Accept': 'application/json'},
                         timeout=(2, 5), allow_redirects=False, stream=True) as response:
            if response.status_code != 200 or response.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                return False
            body = bytearray()
            for part in response.iter_content(2048):
                body.extend(part)
                if len(body) > 8192:
                    return False
            info = json.loads(body)
            return (isinstance(info, dict) and info.get('email') == PRINCIPAL and info.get('verified_email') is True
                    and isinstance(info.get('id'), str) and re.fullmatch(r'[0-9]{1,32}', info['id']) is not None)


class AccesoDelegado(Credentials):
    service_account_email = PRINCIPAL

    def __init__(self):
        super().__init__()
        self._lock = threading.RLock()
        self.generacion = 0

    def refresh(self, request):
        with self._lock:
            try:
                token, expires = _read_grant()
                if not timedelta(0) < expires - datetime.now(UTC) <= timedelta(minutes=11):
                    raise ValueError('Vigencia de la identidad inesperada.')
                new_token = self.token != token
                if new_token:
                    if not principal_verificado(token):
                        raise ValueError('Principal de Google inesperado.')
                elif self.expiry != expires.replace(tzinfo=None):
                    raise ValueError('El vencimiento del mismo token de acceso cambió.')
                if expires <= datetime.now(UTC):
                    raise ValueError('Identidad vencida.')
                self.expiry = expires.replace(tzinfo=None)  # google-auth usa UTC sin tzinfo.
                self.token = token
                if new_token:
                    self.generacion += 1
            except Exception:  # noqa: BLE001 — el proveedor puede incluir el token en sus excepciones.
                self.token = self.expiry = None
                raise RefreshError('No se pudo verificar la identidad temporal del runtime.') from None

    def before_request(self, request, method, url, headers):
        # El controlador rota el archivo atómicamente. Incluso una credencial aún fresca debe ver
        # una retirada del archivo, un vencimiento o un reemplazo antes de enviar el siguiente RPC.
        with self._lock:
            self.refresh(request)
            self.apply(headers)


@lru_cache(maxsize=1)
def _create():
    return AccesoDelegado()


def credential(project: str):
    if not enabled() or project != PROJECT:
        raise ValueError('El proyecto solicitado no corresponde a la identidad delegada.')
    return _create()
