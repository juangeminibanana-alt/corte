"""El ensayo de acceso usa exclusivamente la identidad y un directorio SQLite privado."""

from __future__ import annotations

import atexit
import base64
import hashlib
import hmac
import os
import re
import sqlite3
import stat
import tempfile
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken

MARCADOR = '.cutgc-ensayo-acceso'
CONTENIDO = b'cutgc-qa-posix-20261125\n'
ORIGEN_ESTUDIO = 'https://cutgc-estudio.vercel.app'
ORIGEN_QA = re.compile(r'https://cutgc-estudio-[a-z0-9]{9}-juangeminibanana-5511\.vercel\.app')
GET = frozenset(
    {
        '/api/health',
        '/api/cloud/config',
        '/api/cloud/session',
        '/api/native/auth/request',
        '/api/native/session',
    }
)
POST = frozenset(
    {
        '/api/cloud/login',
        '/api/cloud/logout',
        '/api/native/auth/start',
        '/api/native/auth/poll',
        '/api/native/auth/approve',
        '/api/native/auth/deny',
        '/api/native/auth/google',
        '/api/native/auth/windows/code',
        '/api/native/auth/windows/exchange',
        '/api/native/devices/self/revoke',
    }
)


def comprobar_origen(origen: str, *, permitir_local: bool = False) -> None:
    url = urlsplit(origen)
    if ORIGEN_QA.fullmatch(origen):
        return
    if (
        permitir_local
        and url.scheme == 'http'
        and url.hostname in ('localhost', '127.0.0.1', '::1')
        and not (url.username or url.password or url.path or url.query or url.fragment)
    ):
        return
    raise ValueError('El ensayo requiere la URL inmutable de despliegue del proyecto CUTGC.')


def frio() -> bool:
    valor = os.environ.get('CUTGC_ENSAYO_FRIO', '0')
    if valor not in ('0', '1') or (valor == '1' and (
            os.environ.get('CUTGC_ENSAYO_ACCESO') != '1' or os.environ.get('CUTGC_RUNTIME_GOOGLE_WIF') != '1')):
        raise ValueError('El modo frío requiere el candidato de ensayo de acceso.')
    return valor == '1'


def activo(raiz: Path) -> bool:
    es_frio = frio()
    modo = os.environ.get('CUTGC_ENSAYO_ACCESO', '0')
    if modo not in ('0', '1'):
        raise ValueError('CUTGC_ENSAYO_ACCESO admite únicamente 0 o 1.')
    if modo == '1':
        if os.environ.get('CUTGC_RUNTIME_GOOGLE_WIF') != '1':
            raise ValueError('El ensayo de acceso requiere CUTGC_RUNTIME_GOOGLE_WIF=1.')
        comprobar_marcador(raiz)
        if es_frio:
            # launch.acquire abre el candado con O_CREAT. En un Drive de ensayo ya debe existir.
            candado = (raiz / '.corte-runtime.lock').lstat()
            if not stat.S_ISREG(candado.st_mode) or candado.st_nlink != 1:
                raise ValueError('Falta el candado existente del Drive de ensayo.')
        db = raiz / 'datos' / 'hub.sqlite'
        try:
            info = db.lstat()
            if (
                db.parent.is_symlink()
                or not stat.S_ISREG(info.st_mode)
                or info.st_nlink != 1
                or os.path.lexists(raiz / '.traslado-cutgc')
            ):
                raise ValueError('El ensayo necesita la base de CUTGC en el Drive QA.')
            # Sólo el esquema base. No se crean locks/SHM ni se ejecutan migraciones de negocio.
            with closing(sqlite3.connect(db.as_uri() + '?mode=ro&immutable=1', uri=True)) as conn:
                if conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_ejecuciones'"
                ).fetchone():
                    return True
        except (OSError, sqlite3.Error):
            pass
        raise ValueError('Falta la base de ensayo previamente aprovisionada.')
    if os.path.lexists(raiz / MARCADOR):
        raise ValueError('Un directorio de ensayo no admite el arranque de producción.')
    return False


def comprobar_marcador(raiz: Path) -> None:
    if not raiz.is_absolute() or raiz.resolve() != raiz or not raiz.is_dir():
        raise ValueError('El ensayo requiere el directorio físico del Drive de pruebas.')
    archivo = raiz / MARCADOR
    try:
        with os.fdopen(os.open(archivo, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
            st = os.fstat(f.fileno())
            if (
                stat.S_ISREG(st.st_mode)
                and stat.S_IMODE(st.st_mode) == 0o600
                and st.st_nlink == 1
                and f.read(len(CONTENIDO) + 1) == CONTENIDO
            ):
                return
    except OSError:
        pass
    raise ValueError('Falta el marcador privado del Drive de ensayo de acceso.')


def _privado(raiz: Path, nombre: str) -> Path:
    carpeta = raiz / nombre
    carpeta.mkdir(mode=0o700, exist_ok=True)
    st = carpeta.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_mode & 0o077:
        raise ValueError('El directorio de autenticación de ensayo debe ser privado.')
    return carpeta


def directorio_sesiones(raiz: Path) -> Path:
    if frio():
        raise ValueError('El ensayo frío no usa el directorio persistente de identidad o servicios.')
    comprobar_marcador(raiz)
    return _privado(raiz, '.ensayo-acceso')


def directorio_autenticacion(raiz: Path) -> Path:
    if frio():
        comprobar_marcador(raiz)
        # Cada worker recibe una carpeta nueva, incluso tras una caída o un segundo arranque en la misma VM.
        montajes = Path('/proc/self/mountinfo').read_text().splitlines()
        if not any(line.split(' - ', 1)[0].split()[4] == '/dev/shm'
                   and line.split(' - ', 1)[1].split()[0] == 'tmpfs' for line in montajes):
            raise ValueError('El ensayo frío requiere tmpfs en /dev/shm.')
        temporal = tempfile.TemporaryDirectory(dir='/dev/shm', prefix='cutgc-identidad-fria-')
        atexit.register(temporal.cleanup)
        return Path(temporal.name)
    carpeta = _privado(directorio_sesiones(raiz), 'autenticacion')
    # SQLite puede crear estos archivos auxiliares. No se sigue un enlace a otra BD.
    nombres = {
        db + sufijo
        for db in ('native.sqlite', 'sesiones.sqlite')
        for sufijo in ('', '-wal', '-shm', '-journal')
    }
    for archivo in carpeta.iterdir():
        st = archivo.lstat()
        if archivo.name not in nombres or not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            raise ValueError('El directorio de autenticación contiene un archivo ajeno al ensayo.')
    return carpeta


def identidad_disponible(carpeta: Path) -> bool:
    with closing(sqlite3.connect((carpeta / 'native.sqlite').as_uri() + '?mode=ro', uri=True)) as db:
        return bool(
            db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='devices'").fetchone()
        )


def ruta_permitida(metodo: str, ruta: str, estatico: bool) -> bool:
    if frio():
        from flask import request
        return (metodo in ('GET', 'HEAD') and ruta in ('/api/health', '/api/cloud/session')
                and not request.query_string and not request.headers.get('Cookie')
                and not request.headers.get('Authorization'))
    if metodo in ('GET', 'HEAD'):
        return ruta in GET or (estatico and ruta.split('/', 2)[1] not in ('api', 'img', 'oauth'))
    return metodo == 'POST' and ruta in POST


class CookieEnsayo:
    """El navegador sólo recibe una credencial ligada a la clave y al origen de este ensayo."""

    def __init__(self, secreto: str, origen: str) -> None:
        clave = hmac.digest(secreto.encode(), ('cutgc-ensayo-cookie-v1\0' + origen).encode(), hashlib.sha256)
        self.cifrado = Fernet(base64.urlsafe_b64encode(clave))

    def envolver(self, cookie: str) -> str:
        return self.cifrado.encrypt(cookie.encode('ascii')).decode('ascii')

    def abrir(self, cookie: str | None) -> str | None:
        if not cookie:
            return None
        try:
            return self.cifrado.decrypt(cookie.encode('ascii'), ttl=12 * 3600).decode('ascii')
        except (InvalidToken, UnicodeError):
            return None
