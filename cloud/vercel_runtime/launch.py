"""Arranca un único dueño del Drive y mantiene el candado durante toda la ejecución."""
from __future__ import annotations

import os
import sys
from pathlib import Path

from cloud import ensayo_acceso

from .drain import STATE, register_process
from .storage import MOUNT, acquire, check_dataset, require_drive, verify_filesystem
from .wsgi import shared_secret


def serve(data_dir: Path, port: int, state_dir: Path = STATE) -> None:
    shared_secret()
    os.umask(0o077)
    if (os.environ.get('CUTGC_WIF_PRODUCCION', '0') != '0' or
            (os.environ.get('CUTGC_RUNTIME_GOOGLE_WIF', '0') != '0' and os.environ.get('CUTGC_ENSAYO_ACCESO') != '1')):
        from . import identidad

        os.environ.setdefault('CORTE_RUNTIME', 'vercel-sandbox')
        identidad.enabled()
        if data_dir != MOUNT:
            raise ValueError('La identidad de producción requiere el Drive configurado.')
    ensayo = ensayo_acceso.activo(data_dir)
    if ensayo:
        ensayo_acceso.comprobar_origen(os.environ.get('CORTE_PUBLIC_URL', ''))
    descriptor = acquire(data_dir)
    try:
        register_process(state_dir)
        if not ensayo:
            check_dataset(data_dir, os.environ.get('CORTE_VERCEL_DATA_MODE', 'existing'))
            verify_filesystem(data_dir)
        os.environ.update(CORTE_DATA_DIR=str(data_dir), CORTE_RUNTIME='vercel-sandbox', CORTE_TRUST_PROXY='0')
        os.environ.pop('GUNICORN_CMD_ARGS', None)
        os.set_inheritable(descriptor, True)
        os.execv(sys.executable, [sys.executable, '-m', 'gunicorn', '-c', 'cloud/gunicorn.conf.py',
                                 '--bind', f'0.0.0.0:{port}', 'cloud.vercel_runtime.wsgi:application()'])
    finally:
        os.close(descriptor)


def main() -> None:
    from creatorhub.origen_servicio import origen_del_bundle

    if Path(os.environ.get('CORTE_DATA_DIR', MOUNT)) != MOUNT:
        raise RuntimeError('CORTE_DATA_DIR debe apuntar al Drive en /mnt/corte.')
    require_drive(MOUNT)
    ui = Path('ui/dist')
    origen = os.environ.get('CORTE_PUBLIC_URL', '')
    esperado = origen
    if ensayo_acceso.activo(MOUNT):
        ensayo_acceso.comprobar_origen(origen)
        esperado = ensayo_acceso.ORIGEN_ESTUDIO
    if not (ui / 'cutgc-servicio.json').is_file() or origen_del_bundle(ui) != esperado:
        raise RuntimeError('La dirección de la interfaz del snapshot no corresponde al despliegue.')
    if os.environ.get('CUTGC_WIF_PRODUCCION', '0') == '0':
        os.environ['CUTGC_WEB_ORIGIN'] = os.environ['CORTE_PUBLIC_URL']
    serve(MOUNT, 8000)


if __name__ == '__main__':
    main()
