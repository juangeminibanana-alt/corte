"""Genera el mismo tar.gz para fuentes, UI compilada y ruedas iguales."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from zipfile import ZipFile
from email.parser import BytesParser

ROOT = Path(__file__).resolve().parents[2]
LOCK = Path('cloud/requirements.lock.txt')
TARGET = ('--implementation', 'cp', '--python-version', '3.13', '--abi', 'cp313', '--abi', 'abi3',
          '--abi', 'none', '--platform', 'manylinux_2_34_x86_64', '--platform', 'manylinux_2_28_x86_64',
          '--platform', 'manylinux2014_x86_64')


def normalized(name: str) -> str:
    return re.sub('[-_.]+', '-', name).lower()


def wheel_files(directory: Path) -> dict[str, Path]:
    expected = {}
    for line in (ROOT / LOCK).read_text().splitlines():
        name, version = line.split('==')
        expected[normalized(name)] = version
    found = {}
    for wheel in sorted(directory.glob('*.whl')):
        with ZipFile(wheel) as archive:
            (meta,) = [entry for entry in archive.namelist() if entry.endswith('.dist-info/METADATA')]
            headers = BytesParser().parsebytes(archive.read(meta), headersonly=True)
        name = normalized(headers['Name'])
        if expected.get(name) != headers['Version'] or name in found:
            raise ValueError('Una rueda no corresponde al lock o está duplicada: ' + wheel.name)
        found[name] = wheel
    if missing := sorted(set(expected) - set(found)):
        raise ValueError('Faltan ruedas del lock: ' + ', '.join(missing))
    return {'wheels/' + p.name: p for p in found.values()}


def release_files() -> dict[str, Path]:
    ui = ROOT / 'ui/dist'
    if (not (ui / 'index.html').is_file() or not (ui / 'cutgc-servicio.json').is_file()
            or not list((ui / 'assets').glob('*.js'))):
        raise ValueError('Compila ui/ antes de empaquetar el runtime.')
    hub = ROOT / 'hub/creatorhub'
    files = [ROOT / LOCK, ROOT / 'version.json', *hub.rglob('*.py'), *hub.rglob('*.sql'),
             hub / 'local/plantillas.json', hub / 'origen-servicio.json', *ui.rglob('*')]
    files.extend(p for p in (ROOT / 'cloud').glob('*.py') if p.name not in ('setup.py', 'gateway.py', 'gateway_gunicorn.conf.py'))
    runtime = ROOT / 'cloud/vercel_runtime'
    files.extend(runtime / name for name in ('__init__.py', 'launch.py', 'wsgi.py', 'storage.py', 'drain.py',
                                             'archivos.py', 'traslado.py', 'identidad.py', 'comprobar_identidad.py', 'publicar_acceso.py'))
    result = {}
    for p in files:
        if p.is_symlink():
            raise ValueError('El paquete requiere archivos regulares: ' + str(p.relative_to(ROOT)))
        if p.is_file():
            result[p.relative_to(ROOT).as_posix()] = p
        elif not p.is_dir():
            raise FileNotFoundError(p)
    result.update({name: runtime / name for name in ('start.sh', 'prepare.sh', 'drain.sh', 'python-runtime.json')})
    return result


def entry(name: str, content: bytes, tar: tarfile.TarFile) -> None:
    info = tarfile.TarInfo(name)
    info.size = len(content)
    info.mode = 0o755 if name in ('prepare.sh', 'start.sh', 'drain.sh') else 0o644
    tar.addfile(info, io.BytesIO(content))


def build(output: Path, wheels: Path | None, interpreter: Path | None = None) -> None:
    files = release_files()
    if interpreter is not None:
        expected = json.loads(files['python-runtime.json'].read_bytes())['sha256']
        with interpreter.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
                raise ValueError('El SHA-256 de CPython difiere del publicado.')
        files['cpython.tar.gz'] = interpreter
    if wheels is not None:
        files.update(wheel_files(wheels))
    hashes = []
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        generated = Path(tmp) / 'archive'
        with generated.open('wb') as stream, gzip.GzipFile(filename='', mode='wb', fileobj=stream, mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode='w', format=tarfile.GNU_FORMAT) as tar:
                for name in sorted(files):
                    data = files[name].read_bytes()
                    entry(name, data, tar)
                    hashes.append(hashlib.sha256(data).hexdigest() + '  ' + name + '\n')
                entry('SHA256SUMS', ''.join(hashes).encode(), tar)
        os.replace(generated, output)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    deps = parser.add_mutually_exclusive_group()
    deps.add_argument('--wheelhouse', type=Path, help='Directorio offline con las ruedas Linux CPython 3.13 del lock')
    deps.add_argument('--resolve-in-sandbox', action='store_true',
                      help='Incluye sólo fuentes y lock. prepare.sh descargará las ruedas al construir el snapshot.')
    parser.add_argument('--python-archive', type=Path, help='Archivo offline de CPython indicado en python-runtime.json')
    args = parser.parse_args()
    if args.resolve_in_sandbox:
        build(args.output, None, args.python_archive)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            wheels = args.wheelhouse or Path(tmp) / 'wheels'
            if args.wheelhouse is None:
                subprocess.run([sys.executable, '-m', 'pip', '--disable-pip-version-check', 'download', '--no-deps',
                                '--only-binary=:all:', *TARGET, '-r', str(ROOT / LOCK), '-d', str(wheels)], check=True)
            interpreter = args.python_archive or Path(tmp) / 'cpython.tar.gz'
            if args.python_archive is None:
                release = json.loads((ROOT / 'cloud/vercel_runtime/python-runtime.json').read_text())
                urllib.request.urlretrieve(release['url'], interpreter)
            build(args.output, wheels, interpreter)
    with args.output.open('rb') as stream:
        print(hashlib.file_digest(stream, 'sha256').hexdigest(), args.output.name)


if __name__ == '__main__':
    main()
