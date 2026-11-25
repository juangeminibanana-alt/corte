"""Publica mediante stdin del SDK una delegación breve en memoria de la microVM."""
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time

RAM = Path('/dev/shm')
DIRECTORY = RAM / 'cutgc-runtime-wif'
ACCOUNT = 'cutgc-vercel-runtime@e-book-21589.iam.gserviceaccount.com'
FILE = 'access.json'
LIMIT = 20 * 1024


def expiration(content):
    record = json.loads(content)
    if (set(record) != {'token', 'expiry', 'service_account'} or record['service_account'] != ACCOUNT
            or not isinstance(record['token'], str) or not re.fullmatch(r'[!-~]{1,16384}', record['token'])
            or not isinstance(record['expiry'], str)
            or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z', record['expiry'])):
        raise ValueError('Formato de delegación no válido.')
    return datetime.datetime.fromisoformat(record['expiry'].replace('Z', '+00:00')).timestamp()


def previous_deadline(directory):
    try:
        fd = os.open(FILE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except FileNotFoundError:
        return 0
    with os.fdopen(fd, 'rb') as current:
        s = os.fstat(fd)
        if (not stat.S_ISREG(s.st_mode) or s.st_uid != os.geteuid() or stat.S_IMODE(s.st_mode) != 0o600
                or s.st_nlink != 1 or not 0 < s.st_size <= LIMIT):
            raise ValueError('Archivo de delegación no válido.')
        return expiration(current.read(LIMIT + 1))


def install(folder, content):
    if len(content) > LIMIT:
        raise ValueError('Delegación demasiado larga.')
    deadline = expiration(content)
    now = time.time()
    if not now < deadline <= now + 660:
        raise ValueError('Caducidad no válida.')
    folder.mkdir(mode=0o700, exist_ok=True)
    directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        state = os.fstat(directory)
        if state.st_uid != os.geteuid() or stat.S_IMODE(state.st_mode) != 0o700:
            raise ValueError('Directorio de delegación no válido.')
        fcntl.flock(directory, fcntl.LOCK_EX)
        previous = previous_deadline(directory)
        if previous > now + 660:
            raise ValueError('Caducidad previa no válida.')
        if previous >= deadline:
            return previous
        name = '.access-' + secrets.token_hex(16)
        fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, 'wb') as target:
                target.write(content)
                target.flush()
                os.fsync(target.fileno())
            os.replace(name, FILE, src_dir_fd=directory, dst_dir_fd=directory)
            os.fsync(directory)
        finally:
            try:
                os.unlink(name, dir_fd=directory)
            except FileNotFoundError:
                pass
        return deadline
    finally:
        os.close(directory)


def main():
    os.umask(0o077)
    mounts = (line.split(' - ', 1) for line in Path('/proc/self/mountinfo').read_text().splitlines())
    if RAM.resolve() != RAM or not any(left.split()[4] == str(RAM) and right.split()[0] == 'tmpfs'
                                       for left, right in mounts):
        raise ValueError('Falta el montaje de memoria.')
    # La función de control recibe sólo la caducidad, incluso cuando otro proceso ganó la carrera.
    print(int(install(DIRECTORY, sys.stdin.buffer.read(LIMIT + 1))))


if __name__ == '__main__':
    try:
        main()
    except (OSError, TypeError, KeyError, ValueError, OverflowError):
        sys.exit('No se pudo publicar la credencial temporal en el montaje privado de memoria.')
