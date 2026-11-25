"""Espacios privados de creadores en el único proceso que posee el volumen de CUTGC."""
from __future__ import annotations

from collections import OrderedDict
from contextlib import closing, contextmanager
from dataclasses import dataclass
import hashlib
import logging
from pathlib import Path
import re
import sqlite3
import threading
from typing import Any, Callable, Iterator

from creatorhub.errores import ErrorDominio
from creatorhub.hub import iniciar_hub
from creatorhub.interfaces import OpcionesHub

log = logging.getLogger(__name__)


@dataclass
class _Open:
    hub: Any
    requests: int = 0


class CreatorSpaces:
    def __init__(self, data_dir: str, owner_hub: Any, ui_dir: str, *,
                 factory: Callable[[OpcionesHub], Any] | None = None, max_active: int = 8) -> None:
        if max_active < 1:
            raise ValueError('La capacidad de espacios debe ser positiva.')
        self._root = Path(data_dir).resolve() / 'creadores'
        self._owner = owner_hub
        self._ui = ui_dir
        self._factory = factory or iniciar_hub
        self._max = max_active
        self._lock = threading.RLock()
        self._open: OrderedDict[str, _Open] = OrderedDict()
        self._closed = False
        self._stop = threading.Event()
        self._recovering: threading.Thread | None = None

    @staticmethod
    def key_for(uid: str, *, is_owner: bool = False) -> str:
        if not isinstance(uid, str) or not uid.strip() or len(uid) > 128 or '\x00' in uid:
            raise ValueError('Identidad de creador inválida.')
        return 'owner' if is_owner else hashlib.sha256(uid.encode('utf-8')).hexdigest()

    def _directory(self, key: str) -> Path:
        if not isinstance(key, str) or not re.fullmatch('[0-9a-f]{64}', key):
            raise ValueError('Identificador de espacio inválido.')
        path = self._root / key
        if self._root.is_symlink() or path.is_symlink():
            raise ValueError('Directorio de creador inválido.')
        return path

    def _pending(self, key: str) -> bool:
        database = self._directory(key) / 'datos' / 'hub.sqlite'
        if not database.is_file():
            return False
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=3)) as db:
            return db.execute("SELECT 1 FROM agenda_publicaciones_shop "
                              "WHERE estado IN ('programada','enviando') LIMIT 1").fetchone() is not None

    def _load(self, key: str, *, create: bool) -> Any:
        if self._closed:
            raise RuntimeError('El servicio de creadores está cerrado.')
        if key == 'owner':
            return self._owner
        path = self._directory(key)
        if key in self._open:
            self._open.move_to_end(key)
            return self._open[key].hub
        marker = path / '.registrado'
        if not create and (marker.is_symlink() or not marker.is_file()):
            raise ErrorDominio('no_encontrado', 'El espacio de creador no existe.', http=404)
        if len(self._open) >= self._max:
            for candidate, entry in list(self._open.items()):
                if entry.requests == 0 and not self._pending(candidate):
                    entry.hub.detener(30.0)
                    del self._open[candidate]
                    break
            else:
                raise ErrorDominio('servicio_ocupado', 'Los estudios están ocupados. Vuelve a intentarlo.',
                                   http=503, reintentar_en_s=30)
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        hub = self._factory(OpcionesHub(modo='real', nube=True, sin_lan=True,
                                        raiz_datos=str(path), dir_ui=self._ui, espacio_nube=key))
        try:
            marker.touch(mode=0o600, exist_ok=True)
        except OSError:
            hub.detener(30.0)
            raise
        self._open[key] = _Open(hub)
        return hub

    def for_uid(self, uid: str, *, is_owner: bool = False) -> Any:
        with self._lock:
            return self._load(self.key_for(uid, is_owner=is_owner), create=True)

    def for_key(self, key: str) -> Any:
        with self._lock:
            return self._load(key, create=False)

    def lease_uid(self, uid: str, *, is_owner: bool = False):
        return self._lease(self.key_for(uid, is_owner=is_owner), create=True)

    def lease(self, key: str):
        return self._lease(key, create=False)

    @contextmanager
    def _lease(self, key: str, *, create: bool) -> Iterator[Any]:
        with self._lock:
            hub = self._load(key, create=create)
            entry = self._open.get(key)
            if entry is not None:
                entry.requests += 1
        try:
            yield hub
        finally:
            if entry is not None:
                with self._lock:
                    entry.requests -= 1

    def resume(self) -> None:
        """Reanuda publicaciones pendientes, incluso antes de la siguiente sesión del creador."""
        with self._lock:
            if self._closed or not self._root.exists() or self._recovering and self._recovering.is_alive():
                return
            if self._root.is_symlink():
                log.error('Directorio de estudios no válido; se suspendió su recuperación.')
                return
            retry = set()
            for path in self._root.iterdir():
                if (re.fullmatch('[0-9a-f]{64}', path.name) and not path.is_symlink()
                        and (path / '.registrado').is_file() and not self._resume_one(path.name)):
                    retry.add(path.name)
            if retry:
                self._recovering = threading.Thread(target=self._retry, args=(retry,),
                                                    name='creadores-agenda', daemon=True)
                self._recovering.start()

    def _resume_one(self, key: str) -> bool:
        try:
            if self._pending(key):
                self._load(key, create=False)
            return True
        except (OSError, sqlite3.Error, ErrorDominio, RuntimeError, ValueError):
            log.warning('Agenda de un estudio pendiente de recuperación.')
            return False

    def _retry(self, keys: set[str]) -> None:
        while keys and not self._stop.wait(60):
            with self._lock:
                if self._closed:
                    return
                keys = {key for key in keys if not self._resume_one(key)}

    def close(self) -> None:
        with self._lock:
            self._stop.set()
            self._closed = True
            active = list(self._open.values())
            self._open.clear()
        for entry in active:
            entry.hub.detener(30.0)
