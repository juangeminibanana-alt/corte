"""Private backup and cache objects on the server's single-writer Drive."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from creatorhub.imagenes.claves import nombre_de_cache

BACKUP_LIMIT = 20 * 1024 * 1024
IMAGE_LIMIT = 10 * 1024 * 1024
BACKUP_ID = re.compile(r'[0-9]{10}-[a-f0-9]{32}')
UID = re.compile(r'[A-Za-z0-9_-]{1,128}')


def object_limit(key: str) -> int:
    parts = key.split('/')
    if (len(parts) >= 5 and parts[0] == 'users' and UID.fullmatch(parts[1])
            and parts[2] == 'corte'):
        if (len(parts) == 5 and parts[3] == 'backups' and parts[4].endswith('.json')
                and BACKUP_ID.fullmatch(parts[4][:-5])):
            return BACKUP_LIMIT
        if (len(parts) == 7 and parts[3] == 'images' and parts[4] in ('p', 'a', 'g', 'm', 'v')
                and re.fullmatch('[a-z0-9]{1,2}', parts[5]) and nombre_de_cache(parts[6])):
            return IMAGE_LIMIT
    raise ValueError('Ruta de objeto privado de CUTGC no válida.')


def sync_directory(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class PrivateFiles:
    def __init__(self, root: Path):
        self.root = root.absolute()
        if self.root.is_symlink():
            raise ValueError('La carpeta de objetos privados no puede ser un enlace.')

    def _directory(self, parts: list[str], create: bool = False) -> Path:
        parent = self.root
        for segment in ['', *parts]:
            parent = parent / segment
            if parent.is_symlink():
                raise ValueError('La carpeta privada contiene un enlace.')
            if create and not parent.is_dir():
                parent.mkdir(mode=0o700, exist_ok=True)
                sync_directory(parent.parent)
        return parent

    def path(self, key: str, *, create_parent: bool = False) -> Path:
        object_limit(key)
        *parents, name = key.split('/')
        path = self._directory(parents, create_parent) / name
        if path.is_symlink() or path.exists() and not path.is_file():
            raise ValueError('Objeto privado no válido.')
        return path

    def read(self, key: str) -> bytes:
        limit = object_limit(key)
        with self.path(key).open('rb') as src:
            data = src.read(limit + 1)
        if len(data) > limit or not data and limit == BACKUP_LIMIT:
            raise ValueError('El tamaño del objeto privado no es válido.')
        return data

    def put(self, key: str, data: bytes, *, require_same: bool = True) -> bool:
        """Publish a complete new object without replacing an existing object."""
        limit = object_limit(key)
        if len(data) > limit or not data and limit == BACKUP_LIMIT:
            raise ValueError('El tamaño del objeto privado no es válido.')
        path = self.path(key, create_parent=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.cutgc-', delete=False) as tmp:
            staged = Path(tmp.name)
            try:
                tmp.write(data)
                tmp.flush()
                os.fsync(tmp.fileno())
                try:
                    os.link(staged, path)
                except FileExistsError:
                    if require_same and self.read(key) != data:
                        raise ValueError('El objeto existente tiene otro contenido; se conserva el original.') from None
                    return False
                sync_directory(path.parent)
                return True
            finally:
                staged.unlink(missing_ok=True)

    def list_backups(self, uid: str) -> list[dict]:
        if not UID.fullmatch(uid):
            raise ValueError('UID no válido.')
        directory = self._directory(['users', uid, 'corte', 'backups'])
        if not directory.is_dir():
            return []
        entries = []
        for path in sorted(directory.iterdir()):
            if (path.suffix != '.json' or not BACKUP_ID.fullmatch(path.stem)
                    or path.is_symlink() or not path.is_file()):
                continue
            entries.append({'id': path.stem, 'created_at': 9_999_999_999 - int(path.stem[:10]),
                            'size_bytes': path.stat().st_size})
            if len(entries) == 50:
                break
        return entries


def record(key: str, data: bytes) -> dict:
    limit = object_limit(key)
    if len(data) > limit or not data and limit == BACKUP_LIMIT:
        raise ValueError('Tamaño de objeto fuera del contrato.')
    if key.split('/')[3] == 'backups' and not isinstance(json.loads(data), dict):
        raise ValueError('La copia no contiene un objeto JSON.')
    return {'key': key, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
