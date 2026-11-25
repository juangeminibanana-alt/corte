"""Move private CUTGC bucket objects between an export and an offline Drive mount."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import tempfile

from cloud.private_files import PrivateFiles, UID, object_limit, record, sync_directory


FORMAT = 'cutgc-objetos-1'


def report_failure(error):
    raise error


def inventory(objects: PrivateFiles) -> list[dict]:
    if not objects.root.is_dir():
        raise ValueError('Falta la carpeta de objetos de la exportación.')
    items = []
    for parent, directories, files in os.walk(objects.root, onerror=report_failure):
        for name in directories:
            if (Path(parent) / name).is_symlink():
                raise ValueError('La exportación contiene un enlace.')
        for name in files:
            key = (Path(parent) / name).relative_to(objects.root).as_posix()
            items.append(record(key, objects.read(key)))
    return sorted(items, key=lambda item: item['key'])


def save_manifest(bundle: Path) -> int:
    items = inventory(PrivateFiles(bundle / 'objetos'))
    contents = json.dumps({'format': FORMAT, 'objects': items}, separators=(',', ':'), sort_keys=True).encode()
    target = bundle / 'manifest.json'
    if target.is_symlink():
        raise ValueError('El manifiesto no puede ser un enlace.')
    with tempfile.NamedTemporaryFile(dir=bundle, prefix='.manifest-', delete=False) as tmp:
        staged = Path(tmp.name)
        try:
            tmp.write(contents)
            tmp.flush()
            os.fsync(tmp.fileno())
            try:
                os.link(staged, target)
                sync_directory(bundle)
            except FileExistsError:
                if target.read_bytes() != contents:
                    raise ValueError('El manifiesto cambió. Crea una exportación en una carpeta nueva.') from None
        finally:
            staged.unlink(missing_ok=True)
    return len(items)


def import_files(bundle: Path, destination: PrivateFiles, *, apply: bool) -> tuple[int, int]:
    source = PrivateFiles(bundle / 'objetos')
    manifest = bundle / 'manifest.json'
    if manifest.is_symlink() or not manifest.is_file():
        raise ValueError('Falta un manifiesto ordinario.')
    declared = json.loads(manifest.read_bytes())
    items = inventory(source)
    if declared != {'format': FORMAT, 'objects': items}:
        raise ValueError('Los objetos no coinciden con el manifiesto; comprueba la exportación.')
    pending = []
    for row in items:
        key = row['key']
        path = destination.path(key)
        if not path.exists():
            pending.append(row)
        elif record(key, destination.read(key)) != row:
            raise ValueError('Un objeto del destino tiene otro contenido. Se conservan ambos orígenes.')
    if apply:
        for row in pending:
            key = row['key']
            data = source.read(key)
            if record(key, data) != row:
                raise ValueError('Se modificó la exportación durante la importación.')
            destination.put(key, data)
        for row in items:
            if record(row['key'], destination.read(row['key'])) != row:
                raise ValueError('La verificación de los datos importados falló.')
    return len(items), len(pending)


def export_bucket(bucket, uids: list[str], bundle: Path) -> int:
    if not uids or any(not UID.fullmatch(uid) for uid in uids):
        raise ValueError('Indica el UID de cada cuenta CUTGC que vas a exportar.')
    bundle.mkdir(mode=0o700, parents=True, exist_ok=False)
    objects = PrivateFiles(bundle / 'objetos')
    objects.root.mkdir(mode=0o700)
    for uid in sorted(set(uids)):
        prefix = f'users/{uid}/corte/'
        for blob in bucket.list_blobs(prefix=prefix, timeout=30):
            if blob.name.endswith('/') and not blob.size:
                continue
            limit = object_limit(blob.name)
            if not blob.name.startswith(prefix) or blob.size is None or blob.size > limit or not blob.generation:
                raise ValueError('El objeto del bucket no coincide con el contrato de CUTGC.')
            data = blob.download_as_bytes(if_generation_match=blob.generation, timeout=60)
            if len(data) != blob.size:
                raise ValueError('La descarga del objeto no coincide con su tamaño.')
            record(blob.name, data)
            objects.put(blob.name, data)
    return save_manifest(bundle)


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    export = commands.add_parser('exportar-firebase', help='Descarga objetos del bucket con credenciales de lectura.')
    export.add_argument('--bucket', required=True)
    export.add_argument('--uid', required=True, action='append')
    export.add_argument('exportacion', type=Path)
    commands.add_parser('manifestar', help='Genera un manifiesto desde una exportación local.').add_argument('exportacion', type=Path)
    for name in ('comprobar', 'importar'):
        cmd = commands.add_parser(name)
        cmd.add_argument('exportacion', type=Path)
        cmd.add_argument('--datos', type=Path, required=True, help='CORTE_DATA_DIR del destino montado.')
    args = parser.parse_args(argv)
    os.umask(0o077)
    if args.command == 'exportar-firebase':
        from google.cloud import storage
        count = export_bucket(storage.Client().bucket(args.bucket), args.uid, args.exportacion)
        print(f'Objetos exportados y manifestados: {count}.')
    elif args.command == 'manifestar':
        print(f'Objetos manifestados: {save_manifest(args.exportacion)}.')
    else:
        if not args.datos.is_dir() or args.datos.is_symlink():
            raise ValueError('Indica la carpeta de datos montada y existente.')
        from .storage import acquire
        apply = args.command == 'importar'
        lock = acquire(args.datos) if apply else None
        try:
            if os.path.lexists(args.datos / '.traslado-cutgc'):
                raise ValueError('Termina primero la restauración del directorio de estado.')
            count, pending = import_files(args.exportacion, PrivateFiles(args.datos / 'archivos-privados'), apply=apply)
        finally:
            if lock is not None:
                os.close(lock)
        print(f'Objetos comprobados: {count}. Objetos nuevos en esta pasada: {pending}.')


if __name__ == '__main__':
    main()
