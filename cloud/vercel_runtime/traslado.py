"""Traslado offline del directorio privado entre servidores. No incluir la copia en un despliegue web."""
from __future__ import annotations

import argparse
from contextlib import closing
import ctypes
import hashlib
import json
import os
import re
from pathlib import Path, PurePosixPath
import shutil
import sqlite3
import stat
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

from .storage import LOCK_FILE, acquire

MARCA = '.traslado-cutgc'
PREPARACION = '.traslado-cutgc.preparacion'
RESERVADOS = {LOCK_FILE, MARCA, PREPARACION, 'lost+found'}


def sincronizar_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def propagar(error):
    raise error


def suma(fichero):
    with fichero.open('rb') as fd:
        return hashlib.file_digest(fd, 'sha256').hexdigest()


def inventario(root):
    entries = {}
    for parent, dirs, files in os.walk(root, onerror=propagar):
        if Path(parent) == root:
            dirs[:] = [d for d in dirs if d not in RESERVADOS]
            files = [f for f in files if f not in RESERVADOS]
        for name in sorted([*dirs, *files]):
            path = Path(parent) / name
            st = path.lstat()
            if not (stat.S_ISREG(st.st_mode) or stat.S_ISDIR(st.st_mode)):
                raise ValueError('El origen contiene un enlace o un archivo especial.')
            entries[path.relative_to(root).as_posix()] = (st.st_mode, st.st_size, st.st_ino, st.st_mtime_ns)
    return entries


def exportar(root, output):
    root = root.resolve(strict=True)
    if root in output.resolve().parents or output.exists() or any(os.path.lexists(root / n) for n in (MARCA, PREPARACION)):
        raise ValueError('Elige un archivo nuevo fuera del directorio de datos y completa cualquier restauración pendiente.')
    if not (root / 'datos/hub.sqlite').is_file():
        raise ValueError('Falta la base principal de CUTGC.')
    before = inventario(root)
    with tempfile.NamedTemporaryFile(dir=output.parent) as tmp, ZipFile(tmp, 'w', compression=ZIP_DEFLATED, allowZip64=True) as z:
        files = {}
        dirs = []
        for rel, attr in before.items():
            if stat.S_ISDIR(attr[0]):
                dirs.append(rel)
                continue
            digest = hashlib.sha256()
            with (root / rel).open('rb') as source, z.open('estado/' + rel, 'w', force_zip64=True) as dest:
                while block := source.read(1024 * 1024):
                    dest.write(block)
                    digest.update(block)
            files[rel] = digest.hexdigest()
        if before != inventario(root):
            raise RuntimeError('Los archivos cambiaron durante la copia. Detén todos los escritores y repite.')
        z.writestr('manifest.json', json.dumps({'version': 1, 'directorios': dirs, 'archivos': files}, sort_keys=True))
        z.close()
        tmp.flush()
        os.fsync(tmp.fileno())
        os.link(tmp.name, output)
        sincronizar_dir(output.parent)
    return len(files)


def manifiesto(z):
    m = json.loads(z.read('manifest.json'))
    files, dirs = m['archivos'], m['directorios']
    if (m['version'] != 1 or not isinstance(files, dict) or not isinstance(dirs, list)
            or 'datos/hub.sqlite' not in files or len(set(dirs)) != len(dirs) or set(dirs) & set(files)):
        raise ValueError('Manifiesto de traslado no válido.')
    expected = {'estado/' + rel for rel in files} | {'manifest.json'}
    if set(z.namelist()) != expected or len(z.namelist()) != len(expected):
        raise ValueError('El contenido y el manifiesto de la copia difieren.')
    directories = set(dirs)
    for key in [*dirs, *files]:
        rel = PurePosixPath(key)
        if (not rel.parts or rel.is_absolute() or '..' in rel.parts or '\\' in key or '\x00' in key
                or rel.as_posix() != key or rel.parts[0] in RESERVADOS
                or len(rel.parts) > 1 and rel.parent.as_posix() not in directories):
            raise ValueError('La copia contiene una ruta no admitida.')
    if any(not isinstance(v, str) or not re.fullmatch('[0-9a-f]{64}', v) for v in files.values()):
        raise ValueError('El manifiesto contiene una huella no válida.')
    return files, directories


def extraer(archivo, root):
    with ZipFile(archivo) as z:
        files, dirs = manifiesto(z)
        for rel in sorted(dirs):
            (root / rel).mkdir(mode=0o700)
        for rel, digest in files.items():
            path = root / rel
            hashed = hashlib.sha256()
            with z.open('estado/' + rel) as src, os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as dest:
                while block := src.read(1024 * 1024):
                    dest.write(block)
                    hashed.update(block)
                dest.flush()
                os.fsync(dest.fileno())
            if hashed.hexdigest() != digest:
                raise ValueError('La huella de un archivo no coincide.')
        for rel in sorted(dirs, reverse=True):
            sincronizar_dir(root / rel)
        sincronizar_dir(root)
        return files


def verificar_sqlite(root, archivos, temporal=None):
    for rel in archivos:
        path = root / rel
        with path.open('rb') as f:
            if f.read(16) != b'SQLite format 3\x00':
                if path.suffix == '.sqlite':
                    raise ValueError('Una base SQLite está vacía o tiene una cabecera inválida.')
                continue
        # SQLite puede crear/reconstruir SHM incluso con una conexión de lectura. Sólo se abre una copia privada.
        with tempfile.TemporaryDirectory(dir=temporal) as tmp:
            db = Path(tmp) / 'base'
            shutil.copyfile(path, db)
            for suffix in ('-wal', '-journal'):
                sidecar = path.with_name(path.name + suffix)
                if sidecar.is_file():
                    shutil.copyfile(sidecar, Path(str(db) + suffix))
            with closing(sqlite3.connect(db)) as conn:
                if conn.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                    raise ValueError('Una base de datos no supera quick_check.')
                if path.name == 'hub.sqlite' and not conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_ejecuciones'"
                ).fetchone():
                    raise ValueError('La base principal no contiene el esquema de CUTGC.')


def verificar(archivo):
    with tempfile.TemporaryDirectory() as tmp:
        files = extraer(archivo, Path(tmp))
        verificar_sqlite(Path(tmp), files)
        return len(files)


def contenido(root, files, dirs):
    entries = inventario(root)
    for rel, metadata in entries.items():
        if stat.S_ISDIR(metadata[0]):
            valid = rel in dirs
        else:
            valid = rel in files and suma(root / rel) == files[rel]
        if not valid:
            raise ValueError('Se conserva el destino: contiene una entrada ajena o modificada.')
    return set(entries)


def guardar_marca(root, huella):
    marca = root / MARCA
    if os.path.lexists(marca):
        if marca.is_symlink() or not marca.is_file():
            raise ValueError('El marcador de traslado no es válido.')
        with marca.open('rb') as archivo:
            valor = archivo.read(65)
        if valor == huella.encode():
            return
        if valor and not huella.encode().startswith(valor):
            raise ValueError('El destino tiene una restauración distinta pendiente.')
    # Un corte entre crear y escribir el marcador deja un prefijo recuperable sólo en un destino vacío.
    if any(p.name not in (LOCK_FILE, 'lost+found', MARCA) for p in root.iterdir()):
        raise ValueError('El destino tiene datos. Selecciona un Drive vacío.')
    fd = os.open(marca, os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'wb') as archivo:
        archivo.write(huella.encode())
        archivo.flush()
        os.fsync(archivo.fileno())
    sincronizar_dir(root)


def publicar_raiz(origen, destino):
    # Linux renameat2 con RENAME_NOREPLACE también protege frente a un fichero creado después de verificar.
    mover = ctypes.CDLL(None, use_errno=True).renameat2
    mover.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    if mover(-100, os.fsencode(origen), -100, os.fsencode(destino), 1) != 0:
        numero = ctypes.get_errno()
        raise OSError(numero, os.strerror(numero), destino)


def restaurar(archivo, root):
    root = root.resolve(strict=True)
    huella = suma(archivo)
    with ZipFile(archivo) as z:
        files, dirs = manifiesto(z)
    fd = acquire(root)
    try:
        guardar_marca(root, huella)
        presentes = contenido(root, files, dirs)
        prep = root / PREPARACION
        stage = prep / 'estado'
        validado = prep / 'validado'
        if prep.is_symlink() or validado.is_symlink() or stage.is_symlink():
            raise ValueError('La preparación del traslado contiene un enlace.')
        expected = set(files) | dirs
        if presentes != expected:
            if not validado.is_dir():
                if presentes:
                    raise ValueError('El destino contiene datos sin una preparación verificada.')
                if prep.exists():
                    shutil.rmtree(prep)
                prep.mkdir(mode=0o700)
                stage.mkdir(mode=0o700)
                try:
                    extraer(archivo, stage)
                    verificar_sqlite(stage, files, temporal=prep)
                except Exception:
                    shutil.rmtree(prep)
                    (root / MARCA).unlink()
                    sincronizar_dir(root)
                    raise
                validado.mkdir(mode=0o700)
                sincronizar_dir(prep)
                sincronizar_dir(root)
            guardados = contenido(stage, files, dirs)
            if guardados & presentes or guardados | presentes != expected:
                raise ValueError('Faltan entradas o hay conflictos entre el destino y la preparación.')
            for origen in sorted(stage.iterdir()):
                destino = root / origen.name
                if os.path.lexists(destino):
                    raise ValueError('Se conserva la entrada que ya existe en el destino.')
                publicar_raiz(origen, destino)
                sincronizar_dir(root)
                sincronizar_dir(stage)
            if contenido(root, files, dirs) != expected:
                raise ValueError('El destino difiere de la copia.')
        if prep.exists():
            shutil.rmtree(prep)
            sincronizar_dir(root)
        (root / MARCA).unlink()
        sincronizar_dir(root)
        return len(files)
    finally:
        os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='accion', required=True)
    export = commands.add_parser('exportar')
    export.add_argument('directorio', type=Path)
    export.add_argument('archivo', type=Path)
    export.add_argument('--origen-detenido', action='store_true', required=True)
    commands.add_parser('verificar').add_argument('archivo', type=Path)
    restore = commands.add_parser('restaurar')
    restore.add_argument('archivo', type=Path)
    restore.add_argument('directorio', type=Path)
    a = parser.parse_args()
    os.umask(0o077)
    if a.accion == 'exportar':
        n = exportar(a.directorio, a.archivo)
    elif a.accion == 'verificar':
        n = verificar(a.archivo)
    else:
        n = restaurar(a.archivo, a.directorio)
    print(f'{n} archivos; SHA256 {suma(a.archivo)}')


if __name__ == '__main__':
    main()
