"""Comprueba que Windows y Android llevan el mismo programa, estilos y recursos."""
import hashlib
import sys
import zipfile
from pathlib import Path


def programa(ruta):
    # Cada instalador añade las licencias de sus propias dependencias nativas.
    return ruta != 'licencias.json'


def huella(datos):
    return hashlib.sha256(datos).digest()


def comprobar(raiz, paquetes):
    esperado = {
        f.relative_to(raiz).as_posix(): huella(f.read_bytes())
        for f in raiz.rglob('*') if f.is_file() and programa(f.relative_to(raiz).as_posix())
    }
    if 'index.html' not in esperado or not any(p.endswith('.js') and p.startswith('assets/') for p in esperado):
        raise ValueError('No se encontró la interfaz compilada en el directorio de referencia.')
    for archivo, prefijo in paquetes:
        with zipfile.ZipFile(archivo) as zip_:
            actual = {}
            for entrada in zip_.infolist():
                nombre = entrada.filename.replace('\\', '/')
                if entrada.is_dir() or not nombre.startswith(prefijo):
                    continue
                ruta = nombre[len(prefijo):]
                if programa(ruta):
                    if ruta in actual:
                        raise ValueError(f'{archivo.name} contiene dos copias de {ruta}')
                    actual[ruta] = huella(zip_.read(entrada))
        diferencias = sorted(r for r in actual.keys() | esperado.keys() if actual.get(r) != esperado.get(r))
        if diferencias:
            raise ValueError(f'{archivo.name} difiere del programa de referencia en {diferencias[:8]}')
    print(f'Windows y Android coinciden con los {len(esperado)} archivos de interfaz.')


if __name__ == '__main__':
    referencia, windows, android = map(Path, sys.argv[1:])
    comprobar(referencia, [(windows, 'CreatorHub/_internal/ui/'), (android, 'assets/web/')])
