"""Cliente Windows real: HTTPS privado, DPAPI, SQLite durable y copia local.

La interfaz y los archivos siguen en el equipo. La credencial del dispositivo
nunca cruza el puente JavaScript. La base histórica se conserva y respalda;
la réplica de trabajo usa otra base para no destruir su historial.
"""
from __future__ import annotations

import contextlib
import gzip
import hashlib
import http.client
import io
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
import ssl
import threading
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

from .boveda import BovedaDpapi
from .errores import ErrorDominio
from .interfaces import CTX_UI, RespuestaHttp
from .origen_servicio import HISTORICO, ORIGEN
from .plataforma.windows import actualizacion_flutter
from .plataforma.windows.acceso_google import AccesoGoogleWindows, abrir_edge
from .plataforma.windows.carga_video import RUTA_FOTO_COMENTARIO

MAX_RESPUESTA = 20 * 1024 * 1024
MAX_LOTE = 224 * 1024
IMAGEN_COMUNIDAD = re.compile(r'/api/comunidad/(?:videos/[A-Za-z0-9._~-]{1,900}/portada|imagenes/[A-Za-z0-9._~-]{1,900})')
VIDEOS_CREADORES = re.compile(r'/api/productos/[0-9]{1,25}/videos-creadores(?:/[0-9]{1,25}/portada)?')
_log = logging.getLogger('creatorhub.cliente_nativo')


def codificar(obj: Any) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def respuesta(obj: Any, status: int = 200, extras: list | None = None) -> RespuestaHttp:
    return RespuestaHttp(status, [('Content-Type', 'application/json; charset=utf-8'),
                                 ('Cache-Control', 'no-store'), *(extras or [])], codificar(obj))


def error(codigo: str, texto: str, status: int) -> RespuestaHttp:
    return respuesta({'error': {'codigo': codigo, 'mensaje': texto}}, status)


def ruta_canonica(path: str) -> bool:
    """El puente acepta paths literales; las consultas conservan su codificación normal."""
    if isinstance(path, str) and path.startswith('/api/tiendas/') and '%' in path:
        nombre = path[len('/api/tiendas/'):]
        try:
            decoded = urllib.parse.unquote(nombre, errors='strict')
        except UnicodeDecodeError:
            return False
        return (bool(nombre) and len(nombre) <= 2048 and urllib.parse.quote(decoded, safe="!~*'()-._") == nombre
                and decoded not in ('.', '..') and all(ord(c) >= 32 and ord(c) != 127 for c in decoded)
                and not any(c in decoded for c in ('/', '\\', '#', '?', '%')))
    return (isinstance(path, str) and path.startswith(('/api/', '/img/'))
            and not any(c in path for c in ('%', '\\', '?', '#')) and '//' not in path
            and not any(ord(c) <= 32 or ord(c) == 127 for c in path)
            and not any(segmento in ('.', '..') for segmento in path.split('/')))


class BovedaDispositivo(BovedaDpapi):
    ENTROPIA = b'Corte/dispositivo-nube/v1'
    CAMPOS_SECRETOS = ('native_token',)


class SinRed(Exception):
    pass


class _SinRedireccion(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


class HttpsCorte:
    """Un solo origen, CA/hostname normales, sin proxy ni redirecciones."""
    def __init__(self) -> None:
        self.opener: urllib.request.OpenerDirector | None = None
        self._inicio = threading.Lock()

    def _abridor(self) -> urllib.request.OpenerDirector:
        with self._inicio:
            if self.opener is None:
                self.opener = urllib.request.build_opener(
                    urllib.request.ProxyHandler({}), _SinRedireccion(),
                    urllib.request.HTTPSHandler(context=ssl.create_default_context()))
            return self.opener

    def pedir(self, metodo: str, ruta: str, cuerpo: bytes | None = None, token: str = '',
              expected_creator: str | None = None, *, scope: str | None = None,
              tipo: str = 'application/json') -> RespuestaHttp:
        u = urllib.parse.urlsplit(ruta)
        if (metodo not in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE') or u.scheme or u.netloc or u.fragment
                or not ruta_canonica(u.path) or any(ord(c) < 32 or ord(c) == 127 for c in ruta)):
            raise ValueError('Ruta no permitida')
        headers = {'Accept': 'application/json', 'Accept-Encoding': 'identity',
                   'Origin': ORIGEN, 'X-CH-Hub': '1'}
        if cuerpo is not None:
            headers['Content-Type'] = tipo
        if scope is not None:
            if not re.fullmatch(r'[a-f0-9]{64}', scope):
                raise ValueError('Identidad no válida')
            headers['X-Corte-Cache-Scope'] = scope
        if token:
            headers['Authorization'] = 'Bearer ' + token
        if expected_creator is not None:
            if (not isinstance(expected_creator, str) or not 1 <= len(expected_creator) <= 256
                    or not expected_creator.isascii() or any(ord(c) <= 32 or ord(c) == 127 for c in expected_creator)):
                raise ValueError('Identidad no válida')
            headers['X-Corte-Expected-Creator'] = expected_creator
        req = urllib.request.Request(ORIGEN + ruta, data=cuerpo, headers=headers, method=metodo)
        try:
            try:
                # TikTok puede tardar en confirmar un archivo o una parte de 10 MiB.
                espera = 300 if tipo != 'application/json' else 12
                if metodo == 'GET' and (IMAGEN_COMUNIDAD.fullmatch(u.path) or
                        (u.path.startswith('/api/tendencias/videos/') and u.path.endswith('/portada'))):
                    espera = 30
                if metodo == 'POST' and RUTA_FOTO_COMENTARIO.fullmatch(u.path):
                    espera = 55
                if metodo == 'POST' and (u.path == '/api/ia/planes' or u.path.startswith('/api/ia/chats/')):
                    espera = 45
                if (metodo == 'POST' and u.path in ('/api/ia/codex/completar', '/api/ia/codex/importar')
                        and cuerpo and len(cuerpo) > 1024 * 1024):
                    espera = 120
                remote = self._abridor().open(req, timeout=espera)
            except urllib.error.HTTPError as exc:
                remote = exc
            with remote:
                data = remote.read(MAX_RESPUESTA + 1)
                if len(data) > MAX_RESPUESTA:
                    raise ValueError('Respuesta demasiado grande')
                if remote.headers.get('Content-Encoding', '').lower() == 'gzip':
                    with gzip.GzipFile(fileobj=io.BytesIO(data)) as archive:
                        data = archive.read(MAX_RESPUESTA + 1)
                    if len(data) > MAX_RESPUESTA:
                        raise ValueError('Respuesta demasiado grande')
                allowed = {'content-type', 'etag', 'retry-after', 'cache-control'}
                return RespuestaHttp(remote.code, [(k, v) for k, v in remote.headers.items()
                                                   if k.lower() in allowed], data)
        except (OSError, urllib.error.URLError, TimeoutError, http.client.HTTPException) as exc:
            raise SinRed(type(exc).__name__) from None


class CacheNativa:
    def __init__(self, ruta: Path, scope: str | None = None) -> None:
        self.ruta = ruta
        self.scope = scope
        ruta.parent.mkdir(parents=True, exist_ok=True)
        with self.db() as db:
            db.executescript('''
              PRAGMA journal_mode=WAL;
              CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY, status INTEGER, headers TEXT, body BLOB, at INTEGER);
              CREATE TABLE IF NOT EXISTS cola(id TEXT PRIMARY KEY, op TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'pendiente', resultado TEXT);
              CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS cola_recuperada(id TEXT PRIMARY KEY, scope TEXT NOT NULL, op TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS cola_espacio(scope TEXT NOT NULL, id TEXT NOT NULL, op TEXT NOT NULL,
                  estado TEXT NOT NULL DEFAULT 'pendiente', resultado TEXT, PRIMARY KEY(scope,id));
            ''')

    @contextlib.contextmanager
    def db(self):
        db = sqlite3.connect(self.ruta, timeout=15)
        try:
            db.execute('PRAGMA synchronous=FULL')
            with db:
                yield db
        finally:
            db.close()

    def meta(self, key: str, value: str | None = None) -> str | None:
        with self.db() as db:
            if value is not None:
                db.execute('INSERT INTO meta VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', (key, value))
            row = db.execute('SELECT v FROM meta WHERE k=?', (key,)).fetchone()
            return row[0] if row else None

    def guardar(self, ruta: str, r: RespuestaHttp) -> None:
        if r.status != 200 or not self._imagen_coincide(ruta, r.cabeceras):
            return
        with self.db() as db:
            db.execute('INSERT OR REPLACE INTO cache VALUES (?,?,?,?,?)',
                       (ruta, r.status, json.dumps(r.cabeceras), r.cuerpo, int(time.time())))
            db.execute('DELETE FROM cache WHERE k IN (SELECT k FROM cache WHERE k<>? ORDER BY at DESC LIMIT -1 OFFSET 350)',
                       ('/api/snapshot',))
            while db.execute('SELECT COALESCE(SUM(length(body)),0) FROM cache').fetchone()[0] > 128 * 1024 * 1024:
                db.execute('DELETE FROM cache WHERE k=(SELECT k FROM cache WHERE k<>? ORDER BY at LIMIT 1)',
                           ('/api/snapshot',))

    def tiene_copia(self) -> bool:
        with self.db() as db:
            return db.execute("SELECT 1 FROM cache WHERE k='/api/snapshot'").fetchone() is not None

    def leer(self, ruta: str) -> RespuestaHttp | None:
        with self.db() as db:
            row = db.execute('SELECT status,headers,body,at FROM cache WHERE k=?', (ruta,)).fetchone()
        if row is None:
            return None
        headers = json.loads(row[1])
        if not self._imagen_coincide(ruta, headers):
            # Repara entradas de versiones anteriores sin afectar las imágenes correctas.
            with self.db() as db:
                db.execute('DELETE FROM cache WHERE k=?', (ruta,))
            return None
        if not any(k.lower() == 'cache-control' for k, _ in headers):
            headers.append(('Cache-Control', 'private, no-store'))
        return RespuestaHttp(row[0], [*headers, ('X-CH-Fuente', 'copia'),
                                      ('X-CH-Copia-At', str(row[3]))], row[2])

    @staticmethod
    def _imagen_coincide(ruta: str, headers: list) -> bool:
        u = urllib.parse.urlsplit(ruta)
        if not u.path.startswith('/img/'):
            return True
        query = urllib.parse.parse_qs(u.query, keep_blank_values=True)
        versiones, variantes = query.get('v', []), query.get('t', [])
        if (len(versiones) != 1 or not re.fullmatch(r'[0-9a-f]{8}', versiones[0])
                or len(variantes) > 1 or (variantes and variantes[0] not in ('', 'xs', 'sm', 'md'))):
            return False
        variante = variantes[0] if variantes else ''
        etiqueta = '"' + versiones[0] + ('-' + variante if variante else '') + '"'
        cabeceras = {k.lower(): v for k, v in headers}
        # Es almacenamiento privado sin conexión, separado de la caché HTTP del WebView.
        # Un v=0 o una respuesta de otra versión nunca se vuelve una copia estable.
        return (cabeceras.get('etag') == etiqueta and cabeceras.get('content-type', '').split(';')[0]
                in ('image/jpeg', 'image/png', 'image/webp', 'image/gif'))

    def respaldo_imagen(self, ruta: str) -> RespuestaHttp | None:
        """La copia SM del mismo recurso/version sirve de respaldo, sin guardarla como MD/original."""
        u = urllib.parse.urlsplit(ruta)
        if not u.path.startswith('/img/'):
            return None
        query = urllib.parse.parse_qs(u.query, keep_blank_values=True)
        versiones, variantes = query.get('v', []), query.get('t', [])
        if (len(versiones) != 1 or not re.fullmatch(r'[0-9a-f]{8}', versiones[0])
                or len(variantes) > 1 or (variantes and variantes[0] not in ('', 'xs', 'md'))):
            return None
        copia = self.leer(u.path + '?v=' + versiones[0] + '&t=sm')
        if copia is None:
            return None
        headers = [(k, v) for k, v in copia.cabeceras if k.lower() != 'cache-control']
        return RespuestaHttp(200, [*headers, ('Cache-Control', 'private, no-store')], copia.cuerpo)

    def pendientes(self, todos: bool = False, *, scope: str | None = None) -> list[dict]:
        # La tabla histórica no atribuye un espacio. Sólo una decisión del usuario puede asignárselo.
        tabla = 'cola_espacio' if scope else 'cola'
        where = (' WHERE scope=?' if scope else ' WHERE 1') + ('' if todos else " AND estado='pendiente'")
        with self.db() as db:
            rows = db.execute(f'SELECT op FROM {tabla}{where} ORDER BY rowid', (scope,) if scope else ()).fetchall()
        return [json.loads(row[0]) for row in rows]

    def fijar_titular_del_legado(self) -> None:
        # Congelar la atribución que ya existía en disco antes de adoptar una nueva credencial.
        with self.db() as db:
            db.execute("""INSERT OR IGNORE INTO meta(k,v)
                SELECT 'cola_anterior_titular', COALESCE((SELECT v FROM meta WHERE k='owner_uid'), '')
                WHERE EXISTS (SELECT 1 FROM cola WHERE estado='pendiente')""")

    def reclamar(self, ids: list, scope: str) -> None:
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 200
                or any(not isinstance(x, str) or not 1 <= len(x) <= 128 for x in ids) or len(set(ids)) != len(ids)):
            raise ValueError('Selección de cambios no válida')
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            for op_id in ids:
                row = db.execute("SELECT op FROM cola WHERE id=? AND estado='pendiente'", (op_id,)).fetchone()
                if row is None:
                    destino = db.execute('SELECT scope FROM cola_recuperada WHERE id=?', (op_id,)).fetchone()
                    if destino and destino[0] == scope:
                        continue  # el primer acuse pudo perderse
                    raise ErrorDominio('cuenta_cambio_sin_aplicar', 'El cambio ya no está disponible en esta revisión.', 409)
                self._encolar(db, json.loads(row[0]), scope)
                db.execute('INSERT INTO cola_recuperada VALUES (?,?,?)', (op_id, scope, row[0]))
                db.execute('DELETE FROM cola WHERE id=?', (op_id,))

    @staticmethod
    def _encolar(db, op: dict, scope: str | None) -> None:
        ident, texto = op['op_id'], codificar(op).decode()
        if scope:
            row = db.execute('SELECT op FROM cola_espacio WHERE scope=? AND id=?', (scope, ident)).fetchone()
            if not row:
                db.execute('INSERT INTO cola_espacio(scope,id,op) VALUES (?,?,?)', (scope, ident, texto))
        else:
            row = db.execute('SELECT op FROM cola WHERE id=?', (ident,)).fetchone()
            if not row:
                db.execute('INSERT INTO cola(id,op) VALUES (?,?)', (ident, texto))
        if row and json.loads(row[0]) != op:
            raise ValueError('La operación ya existe con otro contenido')

    def encolar(self, ops: list[dict], scope: str | None = None) -> None:
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            for op in ops:
                self._encolar(db, op, scope)

    def confirmar(self, resultados: list[dict], invalidar_copia: bool = False, *, scope: str | None = None) -> None:
        tabla = 'cola_espacio' if scope else 'cola'
        where = 'id=? AND scope=?' if scope else 'id=?'
        with self.db() as db:
            hubo_resultado = False
            for r in resultados:
                key = (r['op_id'], scope) if scope else (r['op_id'],)
                if r.get('estado') in ('aplicada', 'duplicada'):
                    db.execute(f'DELETE FROM {tabla} WHERE {where}', key)
                    hubo_resultado = True
                elif r.get('estado') in ('conflicto', 'invalida'):
                    db.execute(f'UPDATE {tabla} SET estado=?,resultado=? WHERE {where}',
                               (r['estado'], codificar(r).decode(), *key))
                    hubo_resultado = True
            if invalidar_copia and hubo_resultado:
                # Misma transacción que la confirmación: un cierre aquí no deja visible
                # un cambio rechazado con un marcador que impediría volver a leer Google.
                db.execute("INSERT INTO meta VALUES ('snapshot_revision','') ON CONFLICT(k) DO UPDATE SET v=''" )


class ClienteNativo:
    def __init__(self, hub: Any, transporte: Any = None, boveda: Any = None, abrir: Any = None) -> None:
        self.hub = hub
        self.http = transporte or HttpsCorte()
        nombre_boveda = 'dispositivo_nube.dpapi'
        if ORIGEN != HISTORICO:
            nombre_boveda = f'dispositivo_nube_{hashlib.sha256(ORIGEN.encode()).hexdigest()}.dpapi'
        self.vault = boveda or BovedaDispositivo(str(Path(hub.rutas.secretos, nombre_boveda)))
        self.cache = CacheNativa(Path(hub.rutas.raiz, 'datos', 'cliente_nube.sqlite'))
        self.copia = self.cache
        self.replica_copia = None
        self.cache.fijar_titular_del_legado()
        if ORIGEN == HISTORICO:
            actualizacion_flutter.adoptar_sesion(hub.rutas.raiz, self.cache, self.vault)
        self.lock = threading.RLock()
        self.io_ops = threading.Lock()
        self.work_lock = threading.RLock()
        self.migration_lock = threading.Lock()
        self.parar = threading.Event()
        self.despertar = threading.Event()
        self.pending: AccesoGoogleWindows | None = None
        self.connected = False
        self.mensaje = ''
        self.abrir = abrir or abrir_edge
        self.original_local = hub.local
        self.export_original = hub.local.exportar()
        self.open_id_original = hub.boveda.leer().get('open_id')
        if not self.open_id_original:
            with contextlib.closing(sqlite3.connect(hub.rutas.db)) as db:
                row = db.execute('SELECT open_id FROM auth_estado WHERE id=1').fetchone()
                self.open_id_original = row[0] if row else None
        self.manual_original = (any(self.export_original.get(k) for k in ('planes', 'notas', 'avisos', 'recordatorios'))
                                or any(p.get('rev', 1) > 1 for p in self.export_original.get('plantillas', []))
                                or self.export_original.get('preferencias', {}).get('rev', 1) > 1)
        self._respaldar_historial()
        from .almacen import crear_almacen
        from .local import crear_estado_local
        self.replica = crear_almacen(str(Path(hub.rutas.raiz, 'datos', 'trabajo_nube.sqlite')), hub.reloj)
        self.local = crear_estado_local(self.replica, hub.bus, hub.reloj)
        self.local.sembrar()
        guardado = self.vault.leer().get('workspace_scope')
        if self.token() and isinstance(guardado, str) and re.fullmatch(r'[a-f0-9]{64}', guardado):
            self.copia = self._copia_del_espacio(guardado)
        hub.local = self.local
        self.thread = threading.Thread(target=self._bucle, name='cliente-google', daemon=True)

    def _copia_del_espacio(self, scope: str) -> CacheNativa:
        return CacheNativa(self.cache.ruta.parent / 'creadores' / scope / 'lectura.sqlite', scope)

    def _respaldar_historial(self) -> None:
        backup = Path(self.hub.rutas.raiz, 'datos', 'antes_de_nube.sqlite')
        if not backup.exists() and Path(self.hub.rutas.db).exists():
            with contextlib.closing(sqlite3.connect(self.hub.rutas.db)) as src, \
                    contextlib.closing(sqlite3.connect(backup)) as dst:
                src.backup(dst)
        exported = Path(self.hub.rutas.raiz, 'datos', 'organizacion_antes_de_nube.json')
        if not exported.exists():
            with open(exported, 'xb') as f:
                f.write(codificar(self.export_original)); f.flush(); os.fsync(f.fileno())

    def iniciar(self) -> None:
        self.thread.start()

    def detener(self) -> None:
        with self.lock:
            self._cerrar_acceso()
        self.parar.set(); self.despertar.set()
        self.thread.join(15) if self.thread.is_alive() else None
        if not self.thread.is_alive():
            self.replica.cerrar()

    def token(self) -> str:
        d = self.vault.leer()
        if d.get('service_origin', HISTORICO) != ORIGEN or d.get('expires_at', 0) <= time.time():
            return ''
        return d.get('native_token', '')

    def estado(self) -> dict:
        with self.lock:
            authenticated = bool(self.token())
            connected = self.connected and authenticated
            r = {'native_client': True, 'platform': 'windows', 'authenticated': authenticated,
                 'connected': connected, 'offline': not connected,
                 'hay_copia': self.copia.tiene_copia(),
                 'operaciones_pendientes': len(self.cache.pendientes(scope=self.copia.scope)) if self.copia.scope else 0,
                 'error': self.mensaje or None}
            if authenticated and self.copia.scope:
                with self.cache.db() as db:
                    anteriores = db.execute("SELECT COUNT(*) FROM cola WHERE estado='pendiente'").fetchone()[0]
                if anteriores:
                    if self.cache.meta('cola_anterior_titular') and self.cache.meta('cola_anterior_titular') == self.cache.meta('owner_uid'):
                        r['legacy_pending_count'] = anteriores
            r['connecting'] = self.pending is not None
            if self.manual_original and self.cache.meta('organizacion_migrada') != '1':
                r['migration_pending'] = self.cache.meta('migration_deferred') != '1'
                r['migration_available'] = True
                r['migration_counts'] = {k: len(self.export_original.get(k, []))
                                         for k in ('planes', 'notas', 'avisos', 'recordatorios')}
                r['migration_warning'] = self.mensaje or 'La copia histórica y su respaldo se conservan en este equipo.'
            return r

    def _limpiar_credencial(self, token_visto: str | None = None) -> None:
        with self.lock:
            if token_visto is not None and self.vault.leer().get('native_token') != token_visto:
                return
            self.vault.mutar(lambda d: [d.pop(k, None) for k in ('native_token', 'expires_at', 'device_id', 'workspace_scope', 'service_origin')], True)
            self.connected = False
            with self.work_lock:
                self.replica_copia = None
                self.copia = self.cache

    def remoto(self, metodo: str, ruta: str, cuerpo: Any = None, autenticar: bool = True,
               expected_creator: str | None = None, *, scope: str | None = None,
               tipo: str = 'application/json') -> RespuestaHttp:
        token = self.token() if autenticar else ''
        if autenticar and not token:
            return error('sesion_invalida', 'Inicia sesión con Google para conectar este equipo.', 401)
        try:
            payload = cuerpo if isinstance(cuerpo, bytes) else codificar(cuerpo) if cuerpo is not None else None
            opciones = {}
            if scope is not None:
                opciones['scope'] = scope
            if tipo != 'application/json':
                opciones['tipo'] = tipo
            r = self.http.pedir(metodo, ruta, payload, token, expected_creator, **opciones)
        except (SinRed, OSError):
            self.connected = False
            raise SinRed() from None
        if autenticar:
            if r.status == 401:
                self._limpiar_credencial(token)
            else:
                self.connected = r.status < 500
                if r.status == 200 and ruta == '/api/native/session':
                    identidad = json.loads(r.cuerpo)
                    owner = identidad.get('owner_scope')
                    if identidad.get('authenticated') is True and isinstance(owner, str) and re.fullmatch(r'[a-f0-9]{64}', owner):
                        creator = identidad.get('cache_scope') or owner
                        if not isinstance(creator, str) or not re.fullmatch(r'[a-f0-9]{64}', creator):
                            return error('sesion_no_disponible', 'No pudimos comprobar el espacio de esta cuenta.', 503)
                        with self.lock:
                            if self.token() != token:
                                return error('sesion_invalida', 'Vuelve a entrar con Google.', 401)
                            if self.copia.scope != creator:
                                with self.work_lock:
                                    self.copia = self._copia_del_espacio(creator)
                                    self.vault.mutar(lambda d: d.update(workspace_scope=creator), True)
        return r

    def conectar(self, reabrir: bool = False) -> dict:
        with self.lock:
            if self.token() or self.parar.is_set() or (self.pending is not None and not reabrir):
                return self.estado()
            self._cerrar_acceso()
            self.mensaje = ''
            try:
                self.pending = AccesoGoogleWindows(ORIGEN, self.despertar.set)
                self.abrir(self.pending.url_inicio)
            except OSError:
                self._cerrar_acceso('No se pudo abrir el acceso con Google en Microsoft Edge.')
        self.despertar.set()
        return self.estado()

    def _cerrar_acceso(self, mensaje: str = '') -> None:
        if self.pending:
            self.pending.cerrar()
            self.pending = None
        self.mensaje = mensaje

    def salir(self) -> dict:
        try:
            if self.token():
                self.remoto('POST', '/api/native/devices/self/revoke', {})
        except (SinRed, OSError):
            pass
        with self.lock:
            self._cerrar_acceso()
            self._limpiar_credencial()
        return self.estado()

    def avisos_ventas(self, datos: dict) -> RespuestaHttp:
        if not isinstance(datos, dict) or set(datos) - {'enabled'} or ('enabled' in datos and type(datos['enabled']) is not bool):
            return error('parametros_invalidos', 'La preferencia de avisos no es válida.', 422)
        session = self.remoto('GET', '/api/native/session')
        if session.status != 200:
            return session
        scope = json.loads(session.cuerpo).get('cache_scope')
        if not scope:
            return error('cuenta_requerida', 'Conecta TikTok Shop para configurar avisos de ventas.', 409)
        if 'enabled' not in datos:
            r = self.remoto('GET', '/api/push/status', scope=scope)
        elif datos['enabled']:
            r = self.remoto('POST', '/api/push/register', {'platform': 'windows', 'permission': 'concedido'}, scope=scope)
        else:
            r = self.remoto('DELETE', '/api/push/register', scope=scope)
        if r.status != 200:
            return r
        if datos:
            self.despertar.set()
        return respuesta({'supported': True, 'enabled': json.loads(r.cuerpo).get('enabled') is True, 'permission': 'concedido'})

    def sesion_interfaz(self) -> RespuestaHttp:
        if not self.token():
            return respuesta({'cloud': True, 'authenticated': False})
        r = self.remoto('GET', '/api/native/session')
        if r.status != 200:
            # Esta ruta jamás expone al WebView los campos privados del broker.
            return error('sesion_no_disponible', 'Comprueba tu conexión con CUTGC.', r.status)
        session = json.loads(r.cuerpo)
        datos = {'cloud': True, 'authenticated': session.get('authenticated') is True}
        for key in ('owner_scope', 'cache_scope'):
            value = session.get(key)
            if isinstance(value, str) and re.fullmatch(r'[0-9a-f]{64}', value):
                datos[key] = value
        if session.get('espacio_creador') is True:
            features = session.get('integraciones')
            datos['espacio_creador'] = True
            datos['integraciones'] = {k: isinstance(features, dict) and features.get(k) is True
                                      for k in ('pedidos', 'metricas', 'publicaciones', 'gestion_videos')}
        return respuesta(datos)

    def extraer_producto(self, pid: str, datos: dict, scope: str | None) -> RespuestaHttp:
        if (not isinstance(datos, dict) or set(datos) != {'rev'} or type(datos['rev']) is not int
                or not 0 <= datos['rev'] < 2**53):
            return error('parametros_invalidos', 'Actualiza la ficha antes de consultar el producto.', 422)
        session = self.remoto('GET', '/api/native/session')
        if session.status != 200:
            return session
        if not scope or json.loads(session.cuerpo).get('cache_scope') != scope:
            return error('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta conectada.', 409)
        from .productos_publicos import obtener_producto_publico
        bloques = obtener_producto_publico(pid, int(time.time()))
        return self.remoto('PUT', '/api/productos/' + pid + '/evidencia', {'rev': datos['rev'], **bloques}, scope=scope)

    def _avisar_venta(self, identidad: dict) -> None:
        scope = identidad.get('cache_scope')
        shell = getattr(self.hub, 'ganchos', None)
        mostrar = getattr(shell, 'mostrar_venta', None)
        token = self.token()
        if not token or not callable(mostrar) or not isinstance(scope, str) or not re.fullmatch(r'[a-f0-9]{64}', scope):
            return
        estado = self.remoto('GET', '/api/push/status', scope=scope)
        if estado.status != 200 or not json.loads(estado.cuerpo).get('enabled'):
            return
        avisos = self.remoto('GET', '/api/push/events', scope=scope)
        if avisos.status != 200:
            return
        items = json.loads(avisos.cuerpo).get('items') or []
        if not items:
            return
        evento = items[0]
        ident = str(evento.get('id', ''))
        if not re.fullmatch(r'[0-9]{1,20}', ident) or evento.get('ruta') != '#/ventas':
            return
        clave = 'ultimo_globo_' + scope
        with self.lock:
            if self.token() != token:
                return
            if self.cache.meta(clave) != ident:
                if not mostrar(evento):
                    return
                self.cache.meta(clave, ident)
        self.remoto('POST', '/api/push/ack', {'ids': [ident]}, scope=scope)

    def _consultar_autorizacion(self) -> None:
        with self.lock:
            p = self.pending
            if not p:
                return
            if p.vence <= time.monotonic():
                self._cerrar_acceso('El acceso caducó. Vuelve a entrar con Google.')
                return
            if p.resultado == 'cancelled':
                self._cerrar_acceso('Se canceló el acceso con Google.')
                return
            if not p.resultado:
                return
            datos = {'code': p.resultado, 'state': p.state, 'code_verifier': p.verifier}
        r = self.remoto('POST', '/api/native/auth/windows/exchange', datos, False)
        if r.status == 429 or r.status >= 500:
            return
        with self.lock:
            if self.pending is not p:
                return
            if r.status != 200:
                self._cerrar_acceso('Google no completó el acceso a CUTGC. Vuelve a intentarlo.')
                return
            try:
                d = json.loads(r.cuerpo)
                if (d['estado'] != 'autorizado' or not re.fullmatch(r'corte_native_v1_[A-Za-z0-9_-]{43}', d['token'])
                        or not re.fullmatch(r'[A-Za-z0-9_-]{24}', d['device_id'])
                        or type(d['expires_at']) is not int or d['expires_at'] <= time.time()
                        or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', d['owner']['uid'])):
                    raise ValueError()
            except (ValueError, TypeError, KeyError):
                self._cerrar_acceso('CUTGC no pudo verificar la respuesta de acceso.')
                return
            previous = self.cache.meta('owner_uid')
            if previous and previous != d['owner']['uid']:
                self._cerrar_acceso('La copia de este equipo pertenece a otra cuenta. Entra con su cuenta de Google.')
                return
            self.cache.meta('owner_uid', d['owner']['uid'])
            self.vault.mutar(lambda b: b.update(native_token=d['token'], service_origin=ORIGEN, device_id=d['device_id'],
                                               expires_at=d['expires_at']), True)
            self._cerrar_acceso()
            self.connected = True
        mostrar = getattr(getattr(self.hub, 'ganchos', None), 'mostrar', None)
        if callable(mostrar):
            mostrar()

    def _migrar(self, session: dict) -> None:
        if (not self.manual_original or self.cache.meta('organizacion_migrada') == '1'
                or self.cache.meta('migration_deferred') == '1'):
            return
        if not self.open_id_original or session.get('tiktok_open_id') != self.open_id_original:
            self.mensaje = 'La organización anterior está respaldada. Confirma su cuenta antes de recuperarla.'
            return
        r = self.remoto('POST', '/api/cloud/import', self.export_original,
                        expected_creator=self.open_id_original)
        if r.status == 200:
            self.cache.meta('organizacion_migrada', '1')
            self.mensaje = ''
        else:
            self.mensaje = 'La organización anterior sigue respaldada. No pudimos recuperarla todavía.'

    def recuperar_pendientes(self, datos: dict) -> RespuestaHttp:
        session = self.remoto('GET', '/api/native/session')
        if session.status != 200:
            return session
        identidad = json.loads(session.cuerpo)
        uid = identidad.get('owner', {}).get('uid')
        scope = identidad.get('cache_scope') or identidad.get('owner_scope')
        with self.lock, self.work_lock:
            if (not scope or self.copia.scope != scope or not uid or uid != self.cache.meta('owner_uid')
                    or uid != self.cache.meta('cola_anterior_titular')):
                return error('cuenta_distinta', 'Entra con la cuenta original para recuperar estos cambios.', 409)
            if 'pending_ids' in datos:
                if datos.get('confirm') is not True or datos.get('scope') != scope:
                    return error('cuenta_cambio_sin_aplicar', 'Revisa de nuevo la cuenta de destino.', 409)
                self.cache.reclamar(datos['pending_ids'], scope)
                self.cache.meta('snapshot_revision', '')
                self.despertar.set()
            antiguas = self.cache.pendientes()
            items = []
            for op in antiguas[:200]:
                info = op.get('datos') or op.get('cambios') or {}
                texto = (info.get('titulo') or info.get('texto') or info.get('nombre') or op.get('id')
                         or op.get('op_id')) if isinstance(info, dict) else op.get('op_id')
                items.append({'id': op['op_id'], 'tipo': op.get('tipo', ''), 'texto': str(texto)[:160]})
            return respuesta({'scope': scope, 'cuenta': identidad.get('username') or uid, 'total': len(antiguas),
                              'items': items})

    def migrar(self, confirm: bool) -> RespuestaHttp:
        if not self.token():
            return error('sesion_invalida', 'Conecta este equipo con Google.', 401)
        if not confirm:
            self.cache.meta('migration_deferred', '1')
            return respuesta(self.estado())
        with self.migration_lock:
            session = self.remoto('GET', '/api/native/session')
            if session.status != 200:
                return session
            creator = json.loads(session.cuerpo).get('tiktok_open_id')
            if self.open_id_original and creator != self.open_id_original:
                return error('cuenta_distinta', 'La organización anterior pertenece a otra cuenta de TikTok. '
                             'Conservamos su respaldo y no mezclamos los datos.', 409)
            if not creator:
                return error('sin_credenciales', 'Conecta primero tu cuenta de TikTok en Corte.', 409)
            r = self.remoto('POST', '/api/cloud/import', self.export_original, expected_creator=creator)
            if r.status != 200:
                return r
            self.cache.meta('organizacion_migrada', '1')
            self.mensaje = ''
            self.despertar.set()
            return respuesta(self.estado())

    def _actualizar_copia(self) -> bool:
        from .local.estado import MAX_OPS
        copia = self.copia
        r = self.remoto('GET', '/api/snapshot', scope=copia.scope)
        if r.status != 200:
            return False
        data = json.loads(r.cuerpo)
        if (data.get('version_esquema') != 1 or not isinstance(data.get('muestras'), list)
                or not isinstance(data.get('local'), dict)
                or any(not isinstance(data['local'].get(k), list)
                       for k in ('planes', 'notas', 'recordatorios', 'avisos', 'plantillas'))):
            raise ValueError('Copia incompleta')
        with self.work_lock:
            if self.copia is not copia:
                return False
            copia.guardar('/api/snapshot', r)
            pendientes = self.cache.pendientes(scope=copia.scope) if copia.scope else []
            # La réplica reconstruida solo se publica cuando contiene la copia y todos sus pendientes.
            self.replica_copia = None
            self.replica.borrar('todo')
            self.local.importar({'formato': 'corte-local', 'version': 1, **data['local']})
            for inicio in range(0, len(pendientes), MAX_OPS):
                self.local.aplicar_ops(pendientes[inicio:inicio + MAX_OPS], CTX_UI)
            self.replica_copia = copia
        for ruta in data.get('imagenes', [])[:16]:
            if self.parar.is_set() or self.copia is not copia:
                break
            if isinstance(ruta, str) and ruta.startswith('/img/') and not copia.leer(ruta):
                copia.guardar(ruta, self.remoto('GET', ruta))
        return True

    def flush(self) -> None:
        if not self.io_ops.acquire(blocking=False):
            return
        try:
            scope = self.copia.scope
            if not scope:
                return
            pending = self.cache.pendientes(scope=scope)
            batch: list[dict] = []
            for op in pending:
                if batch and (len(batch) >= 200 or len(codificar({'ops': [*batch, op]})) > MAX_LOTE):
                    if not self._enviar_lote(batch, scope):
                        return
                    batch = []
                if len(codificar({'ops': [op]})) > MAX_LOTE:
                    self.cache.confirmar([{'op_id': op['op_id'], 'estado': 'invalida', 'error': 'El cambio es demasiado grande.'}],
                                         invalidar_copia=True, scope=scope)
                    continue
                batch.append(op)
            if batch:
                self._enviar_lote(batch, scope)
        finally:
            self.io_ops.release()

    def _enviar_lote(self, batch: list[dict], scope: str) -> bool:
        r = self.remoto('POST', '/api/local/ops', {'ops': batch}, scope=scope)
        if r.status != 200:
            return False
        cuerpo = json.loads(r.cuerpo)
        resultados = cuerpo.get('resultados') if isinstance(cuerpo, dict) else None
        enviados = {op['op_id'] for op in batch}
        if not isinstance(resultados, list):
            return False
        for recibo in resultados:
            if not isinstance(recibo, dict) or recibo.get('estado') not in ('aplicada', 'duplicada', 'conflicto', 'invalida'):
                return False
            ident = recibo.get('op_id')
            if not isinstance(ident, str) or ident not in enviados:
                return False
            enviados.remove(ident)
        self.cache.confirmar(resultados, invalidar_copia=True, scope=scope)
        return not enviados

    def aplicar_ops(self, ops: list[dict], esperado: str | None = None) -> dict:
        if not isinstance(ops, list) or not 1 <= len(ops) <= 200:
            raise ValueError('Lote inválido')
        if any(not isinstance(op, dict) or not isinstance(op.get('op_id'), str)
               or not 1 <= len(op['op_id']) <= 128 for op in ops):
            raise ValueError('Operación inválida')
        # Persist before local application. Replays use the same op_id.
        with self.work_lock:
            scope = self.copia.scope
            if not scope or (esperado is not None and esperado != scope) or self.replica_copia is not self.copia:
                raise ErrorDominio('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta y su copia antes de guardar.', 409)
            self.cache.encolar(ops, scope)
            result = self.local.aplicar_ops(ops, CTX_UI)
        self.cache.confirmar([r for r in result['resultados'] if r['estado'] in ('conflicto', 'invalida')], scope=scope)
        result['en_cola'] = [r['op_id'] for r in result['resultados'] if r['estado'] in ('aplicada', 'duplicada')]
        self.despertar.set()
        return result

    def _bucle(self) -> None:
        while not self.parar.is_set():
            delay = 15
            try:
                if self.pending:
                    self._consultar_autorizacion(); delay = 3
                if self.token():
                    session = self.remoto('GET', '/api/native/session')
                    if session.status == 200:
                        identidad = json.loads(session.cuerpo)
                        if identidad.get('owner', {}).get('uid') == self.cache.meta('owner_uid'):
                            try:
                                actualizacion_flutter.importar_cola(self.cache, identidad.get('cache_scope'))
                            except (ValueError, TypeError, OSError, KeyError):
                                self.mensaje = 'La copia anterior de tus cambios está guardada y requiere revisión.'
                        self._migrar(identidad)
                        self.flush()
                        rev = self.remoto('GET', '/api/cloud/revision')
                        if rev.status == 200:
                            data = json.loads(rev.cuerpo)
                            self.copia.guardar('/api/cloud/revision', rev)
                            if (self.replica_copia is not self.copia or self.copia.leer('/api/snapshot') is None
                                    or self.cache.meta('snapshot_revision') != data.get('revision')):
                                if self._actualizar_copia():
                                    self.cache.meta('snapshot_revision', data['revision'])
                            delay = 3 if data.get('sync', {}).get('en_curso') else 15
                        self._avisar_venta(identidad)
            except (SinRed, OSError):
                self.connected = False
            except Exception as exc:
                _log.warning('No se completó una actualización nativa (%s)', type(exc).__name__)
            self.despertar.wait(delay); self.despertar.clear()

    def archivo_imagen(self, ruta: str) -> str | None:
        if not self.token():
            return None
        copia = self.copia
        r = copia.leer(ruta) if copia.scope else None
        if r is None:
            try:
                r = self.remoto('GET', ruta)
            except SinRed:
                return None
        if r.status != 200 or self.copia is not copia or not self.token():
            return None
        mime = dict((k.lower(), v) for k, v in r.cabeceras).get('content-type', '').split(';')[0]
        ext = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif'}.get(mime)
        if not ext:
            return None
        file = Path(self.hub.rutas.cache_img, 'nativo', copia.ruta.parent.name, hashlib.sha256(ruta.encode()).hexdigest() + ext)
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(r.cuerpo)
        return str(file)


class DespachadorNativo:
    cliente_windows = True

    def __init__(self, client: ClienteNativo, local: Any) -> None:
        self.client, self.local = client, local

    def despachar(self, metodo, ruta, consulta, cabeceras, cuerpo, ctx):
        c = self.client
        try:
            if not ruta_canonica(ruta):
                return error('parametros_invalidos', 'La ruta no es válida.', 422)
            if ruta == '/api/native/session' and metodo == 'GET':
                return respuesta(c.estado())
            if ruta == '/api/cloud/session' and metodo == 'GET':
                return c.sesion_interfaz()
            if ruta == '/api/native/connect' and metodo == 'POST':
                datos = json.loads(cuerpo or b'{}')
                return respuesta(c.conectar(reabrir=isinstance(datos, dict) and datos.get('reabrir') is True))
            if ruta == '/api/native/logout' and metodo == 'POST':
                return respuesta(c.salir())
            if ruta == '/api/native/sales_notifications' and metodo == 'POST':
                return c.avisos_ventas(json.loads(cuerpo or b'{}'))
            if ruta == '/api/native/migrate' and metodo == 'POST':
                data = json.loads(cuerpo)
                if isinstance(data, dict) and data.get('review_pending') is True:
                    return c.recuperar_pendientes(data)
                if not isinstance(data.get('confirm'), bool):
                    raise ValueError('Confirma la recuperación')
                return c.migrar(data['confirm'])
            if ruta == '/api/native/ops' and metodo == 'GET':
                if not c.token():
                    return error('sesion_invalida', 'Inicia sesión con Google.', 401)
                return respuesta({'ops': c.cache.pendientes(scope=c.copia.scope) if c.copia.scope else []})
            if ruta == '/api/native/ops' and metodo == 'POST':
                if not c.token():
                    return error('sesion_invalida', 'Inicia sesión con Google.', 401)
                esperado = next((v for k, v in cabeceras.items() if k.lower() == 'x-corte-cache-scope'), None)
                return respuesta(c.aplicar_ops(json.loads(cuerpo).get('ops'), esperado))
            if ruta == '/api/native' or ruta.startswith('/api/native/'):
                return error('no_encontrado', 'Esta acción del dispositivo no está disponible.', 404)
            if ruta.startswith('/api/lan'):
                return error('no_disponible', 'Los dispositivos se conectan con Google, sin emparejamiento Wi-Fi.', 410)
            locales = ('/api/ajustes/pc', '/api/datos/uso', '/api/sistema/abrir', '/api/health')
            trabajo = ('/api/plan', '/api/notas', '/api/recordatorios', '/api/avisos', '/api/plantillas', '/api/preferencias')
            if ruta in locales:
                return self.local.despachar(metodo, ruta, consulta, cabeceras, cuerpo, ctx)
            if not c.token():
                return error('sesion_invalida', 'Inicia sesión con Google para conectar este equipo.', 401)
            if ruta == '/api/local/importar' and metodo == 'POST':
                from .api.archivos import leer_json_usuario, MAX_PLAN_BYTES
                data = leer_json_usuario(json.loads(cuerpo).get('ruta'), MAX_PLAN_BYTES)
                if not isinstance(data, dict) or data.get('formato') != 'corte-local' or data.get('version') != 1:
                    return error('archivo_invalido', 'Elige una exportación de organización de Corte.', 422)
                campos = ('formato', 'version', 'exportado_at', 'planes', 'avisos', 'notas', 'recordatorios',
                          'plantillas', 'preferencias')
                session = c.remoto('GET', '/api/native/session')
                if session.status != 200:
                    return session
                creator = json.loads(session.cuerpo).get('tiktok_open_id')
                if not creator:
                    return error('sin_credenciales', 'Conecta primero tu cuenta de TikTok en Corte.', 409)
                r = c.remoto('POST', '/api/cloud/import', {k: data[k] for k in campos if k in data},
                             expected_creator=creator)
                c.despertar.set()
                return r
            copia = c.copia
            if metodo == 'GET' and any(ruta == x or ruta.startswith(x + '/') for x in trabajo):
                with c.work_lock:
                    if copia.scope and c.copia is copia and c.replica_copia is copia:
                        limpias = {k: v for k, v in cabeceras.items() if k.lower() != 'if-none-match'}
                        r = self.local.despachar(metodo, ruta, consulta, limpias, cuerpo, ctx)
                        r.cabeceras.extend([('X-CH-Fuente', 'copia'), ('X-CH-Copia-At', str(int(time.time())))])
                        return r
                return c.remoto(metodo, ruta + ('?' + consulta if consulta else ''))
            completa = ruta + ('?' + consulta if consulta else '')
            if VIDEOS_CREADORES.fullmatch(ruta):
                if metodo != 'GET':
                    return error('metodo_no_permitido', 'Sólo se admite la consulta del producto.', 405)
                if cuerpo or (consulta and not re.fullmatch(r'pagina=[1-9][0-9]*', consulta)):
                    return error('parametros_invalidos', 'Revisa la página solicitada.', 422)
                alcance = next((v for k, v in cabeceras.items() if k.lower() == 'x-corte-cache-scope'), None)
                if not copia.scope or alcance != copia.scope:
                    return error('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta conectada.', 409)
                r = c.remoto('GET', completa, scope=alcance)
                if r.status != 401 and (c.copia is not copia or not c.token()):
                    return error('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta conectada.', 409)
                return r
            if metodo == 'GET' and ruta.startswith('/api/tendencias/'):
                return c.remoto(metodo, completa)
            if metodo == 'GET' and IMAGEN_COMUNIDAD.fullmatch(ruta):
                # El servidor valida el ticket de la imagen contra la cuenta de esta sesión nativa.
                return c.remoto(metodo, completa)
            if ruta.startswith(('/api/ia/', '/api/comunidad/')):
                # Las conversaciones privadas sólo se consultan en línea y en su cuenta.
                scope_ia = next((v for k, v in cabeceras.items() if k.lower() == 'x-corte-cache-scope'), '')
                if not re.fullmatch(r'[a-f0-9]{64}', scope_ia):
                    return error('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta conectada.', 409)
                return c.remoto(metodo, completa, json.loads(cuerpo) if cuerpo else None, scope=scope_ia)
            if metodo == 'GET' and not c.connected:
                cached = (copia.leer(completa) or copia.respaldo_imagen(completa)) if copia.scope else None
                c.despertar.set()
                return cached or error('sin_conexion', 'Esta vista todavía no está en la copia guardada.', 503)
            try:
                from .plataforma.windows.carga_video import limite_archivo
                scope = next((v for k, v in cabeceras.items() if k.lower() == 'x-corte-cache-scope'), None)
                if scope is not None and not re.fullmatch(r'[a-f0-9]{64}', scope):
                    return error('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta conectada.', 409)
                producto = re.fullmatch(r'/api/productos/([0-9]{1,25})/extraer', ruta)
                if producto and metodo == 'POST' and not consulta:
                    return c.extraer_producto(producto[1], json.loads(cuerpo or b'{}'), scope)
                if limite_archivo(metodo, ruta):
                    tipo = next((v for k, v in cabeceras.items() if k.lower() == 'content-type'), '')
                    if metodo == 'POST':
                        correcto = re.fullmatch(r'multipart/form-data;\s*boundary=(?:"[A-Za-z0-9._\-]{1,70}"|[A-Za-z0-9._\-]{1,70})', tipo, re.I)
                    else:
                        correcto = tipo.lower() == 'application/octet-stream'
                    if not correcto or consulta:
                        return error('formato_invalido', 'Envía el video en el formato indicado.', 415)
                    r = c.remoto(metodo, completa, cuerpo, scope=scope, tipo=tipo)
                else:
                    r = c.remoto(metodo, completa, json.loads(cuerpo) if cuerpo else None, scope=scope)
                if r.status == 401:
                    return r
                if copia is not c.copia or not c.token():
                    return error('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta conectada.', 409)
                if metodo == 'GET' and copia.scope and r.status in (404, 429, 503):
                    respaldo = copia.respaldo_imagen(completa)
                    if respaldo is not None:
                        return respaldo
                if metodo == 'GET' and r.status == 200:
                    if ruta == '/api/session':
                        d = json.loads(r.cuerpo)
                        d['native_client'] = True
                        d['capacidades'].update(lan_admin=False, portapapeles=True)
                        d['plataforma'] = 'windows'
                        r = respuesta(d)
                    if copia.scope:
                        copia.guardar(completa, r)
                return r
            except SinRed:
                if copia is not c.copia or not c.token():
                    return error('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta conectada.', 409)
                cached = (copia.leer(completa) or copia.respaldo_imagen(completa)) if metodo == 'GET' and copia.scope else None
                return cached or error('sin_conexion', 'Sin conexión. Puedes consultar la copia guardada.', 503)
        except ErrorDominio as exc:
            return respuesta(exc.a_respuesta(tuple(c.vault.secretos_vivos())), exc.http)
        except (ValueError, TypeError, KeyError):
            return error('parametros_invalidos', 'No pudimos completar esa solicitud.', 422)
        except (SinRed, OSError):
            return error('sin_conexion', 'No pudimos conectar con Corte. Inténtalo de nuevo.', 503)
