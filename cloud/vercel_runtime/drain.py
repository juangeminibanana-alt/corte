"""Drenaje de la sesión actual de la microVM antes de liberar el Drive."""
from __future__ import annotations

import os
from pathlib import Path
import signal
import stat
import time

from .storage import MOUNT, acquire, require_drive

STATE = Path('/dev/shm') / f'cutgc-runtime-{os.getuid()}'


def prepare_state(state: Path) -> None:
    state.mkdir(mode=0o700, exist_ok=True)
    info = state.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError('El directorio de control de la sesión no es privado.')


def process_start(pid: int) -> str:
    # Campo 22 en proc_pid_stat. El nombre entre paréntesis puede contener espacios.
    return Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[19]


def register_process(state: Path) -> None:
    prepare_state(state)
    if (state / 'cerrando').exists():
        raise RuntimeError('Esta sesión está cerrando. Usa la siguiente sesión del Sandbox.')
    pid = os.getpid()
    temporary = state / f'.master-{pid}'
    temporary.write_text(f'{pid} {process_start(pid)}\n')
    temporary.replace(state / 'master')


def terminate_registered(state: Path, previous: tuple[int, str] | None) -> tuple[int, str] | None:
    try:
        value, expected = (state / 'master').read_text().split()
        pid = int(value)
        owner = (pid, expected)
        if previous == owner:
            return previous
        fd = os.pidfd_open(pid)
        try:
            if process_start(pid) == expected:
                signal.pidfd_send_signal(fd, signal.SIGTERM)
                return owner
        finally:
            os.close(fd)
    except (FileNotFoundError, ProcessLookupError):
        pass
    return previous


def drain(root: Path, state: Path, timeout: float = 50) -> None:
    prepare_state(state)
    (state / 'cerrando').touch(mode=0o600, exist_ok=True)
    deadline = time.monotonic() + timeout
    signalled = None
    while True:
        try:
            fd = acquire(root)
        except BlockingIOError:
            signalled = terminate_registered(state, signalled)
        else:
            os.close(fd)
            return
        if time.monotonic() >= deadline:
            raise TimeoutError('El proceso no liberó el Drive dentro del plazo de drenaje.')
        time.sleep(0.25)


if __name__ == '__main__':
    require_drive(MOUNT)
    drain(MOUNT, STATE)
