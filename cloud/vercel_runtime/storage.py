"""Preflight del Drive con el mismo usuario que servirá la aplicación."""
from __future__ import annotations

import fcntl
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing

MOUNT = Path('/mnt/corte')
LOCK_FILE = '.corte-runtime.lock'


def require_drive(root: Path) -> None:
    mounts = [line.split() for line in Path('/proc/self/mountinfo').read_text().splitlines()]
    if (root != MOUNT or root.resolve() != root
            or not any(parts[4] == str(root) and 'rw' in parts[5].split(',') for parts in mounts)):
        raise RuntimeError('Falta el Drive de datos montado en lectura/escritura en /mnt/corte.')


def acquire(root: Path) -> int:
    fd = os.open(root / LOCK_FILE, os.O_NOFOLLOW | os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BaseException:
        os.close(fd)
        raise
    return fd


def check_dataset(root: Path, mode: str) -> None:
    if os.path.lexists(root / '.traslado-cutgc'):
        raise RuntimeError('La restauración del Drive está incompleta. Termina el traslado antes de iniciar.')
    if mode not in ('new', 'existing'):
        raise ValueError('CORTE_VERCEL_DATA_MODE admite existing o new.')
    database = root / 'datos' / 'hub.sqlite'
    if database.is_symlink() or database.parent.is_symlink():
        raise RuntimeError('El almacén principal debe estar dentro del Drive.')
    if database.is_file():
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_ejecuciones'").fetchone():
                return
        raise RuntimeError('El archivo principal no contiene la base de CUTGC.')
    if mode == 'existing' or any(p.name not in (LOCK_FILE, 'lost+found') for p in root.iterdir()):
        raise RuntimeError('Falta la base anterior. Comprueba el Drive y la copia antes de iniciar.')


def competing_writer(database: Path) -> None:
    with closing(sqlite3.connect(database, timeout=0)) as db:
        if db.execute('SELECT valor FROM prueba').fetchone() != (1,):
            raise RuntimeError('La segunda conexión no pudo leer el estado confirmado.')
        try:
            db.execute('BEGIN IMMEDIATE')
        except sqlite3.OperationalError as error:
            if error.sqlite_errorcode == sqlite3.SQLITE_BUSY:
                return
            raise
    raise RuntimeError('El Drive permitió dos escritores SQLite simultáneos.')


def verify_filesystem(root: Path) -> None:
    with tempfile.TemporaryDirectory(prefix='.prueba-corte-', dir=root) as directory:
        database = Path(directory) / 'prueba.sqlite'
        with closing(sqlite3.connect(database)) as db:
            if db.execute('PRAGMA journal_mode=WAL').fetchone() != ('wal',):
                raise RuntimeError('El Drive no soporta WAL.')
            db.execute('PRAGMA synchronous=FULL')
            db.execute('CREATE TABLE prueba(valor INTEGER)')
            db.execute('INSERT INTO prueba VALUES(1)')
            db.commit()
            db.execute('BEGIN IMMEDIATE')
            db.execute('UPDATE prueba SET valor=2')
            subprocess.run([sys.executable, '-m', 'cloud.vercel_runtime.storage', str(database)],
                           check=True, timeout=12)
            db.commit()
            if db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0] != 0:
                raise RuntimeError('No se pudo confirmar el checkpoint de prueba.')
        renamed = database.with_suffix('.movida')
        os.replace(database, renamed)
        linked = renamed.with_suffix('.enlazada')
        os.link(renamed, linked)
        try:
            os.link(renamed, linked)
        except FileExistsError:
            pass
        else:
            raise RuntimeError('El Drive permitió reemplazar un archivo durante su publicación exclusiva.')
        dirfd = os.open(directory, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(dirfd)
        finally:
            os.close(dirfd)
        with closing(sqlite3.connect(linked)) as db:
            if db.execute('SELECT valor FROM prueba').fetchone() != (2,):
                raise RuntimeError('La reapertura de la base de prueba perdió la escritura.')


if __name__ == '__main__':
    competing_writer(Path(sys.argv[1]))
