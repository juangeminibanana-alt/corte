"""Empaqueta un Build Output comprobado junto a las fuentes mínimas para recompilar en Vercel."""

import argparse
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path

from preparar_fuentes_vercel import RAIZ, preparar


def comprobar_enrutamiento(output: Path) -> None:
    funciones = output / 'functions'
    publicadas = {p.relative_to(funciones).as_posix() for p in funciones.rglob('*.func') if p.is_dir()}
    if publicadas != {'api/cutgc.func', 'cutgc-upload.func'}:
        raise ValueError('El Build Output debe contener exactamente el gateway y el middleware de subidas.')
    nodo = json.loads((funciones / 'api/cutgc.func/.vc-config.json').read_bytes())
    edge = json.loads((funciones / 'cutgc-upload.func/.vc-config.json').read_bytes())
    if ((nodo.get('runtime'), nodo.get('handler')) != ('nodejs24.x', 'index.mjs')
            or (edge.get('runtime'), edge.get('entrypoint')) != ('edge', 'index.js')
            or (funciones / 'cutgc-upload.func/index.js').read_bytes() != (RAIZ / 'vercel/backend/cargas-edge.mjs').read_bytes()):
        raise ValueError('Los puntos de entrada Node o Edge no corresponden al producto.')
    # Compara toda la tabla con el constructor oficial, sin compilar la UI ni resolver dependencias.
    visor = (output / 'static/ver-publicacion.html').read_text(encoding='utf-8')
    politicas = re.findall(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)">', visor)
    if len(politicas) != 1:
        raise ValueError('No se puede verificar la política de seguridad del visor público.')
    esperada = configuracion_productiva(politicas[0])
    if json.loads((output / 'config.json').read_bytes()) != esperada:
        raise ValueError('La configuración v3 no coincide con las rutas de producción del gateway, Edge y estudio.')


def configuracion_productiva(csp_visor: str) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        raiz = Path(tmp)
        scripts = raiz / 'scripts'
        publico = raiz / 'ui/.vercel-publico'
        scripts.mkdir()
        publico.mkdir(parents=True)
        (raiz / 'ui/dist').mkdir()
        (publico / 'csp.txt').write_text(csp_visor, encoding='utf-8')
        (publico / 'ver-publicacion.html').touch()
        for recurso in ('firebase.json', 'scripts/preparar_vercel.mjs'):
            (raiz / recurso).write_bytes((RAIZ / recurso).read_bytes())
        # El empaquetador invoca el SDK sólo después de escribir config.json. Aquí sólo se comprueban rutas.
        (scripts / 'empaquetar_gateway_vercel.mjs').touch()
        subprocess.run(['node', 'scripts/preparar_vercel.mjs'], cwd=raiz, check=True,
                       env={'PATH': os.environ['PATH'], 'LANG': 'C.UTF-8', 'VERCEL_ENV': 'production',
                            'CUTGC_WIF_PRODUCCION': '1', 'CUTGC_RUNTIME_GOOGLE_WIF': '1',
                            'CUTGC_WEB_ORIGIN': 'https://cutgc-estudio.vercel.app'})
        return json.loads((raiz / '.vercel/output/config.json').read_bytes())


def agregar(tar: tarfile.TarFile, nombre: str, contenido: bytes) -> None:
    info = tarfile.TarInfo(nombre)
    info.mode = 0o644
    info.size = len(contenido)
    tar.addfile(info, io.BytesIO(contenido))


def archivar(output: Path, entrega: Path, archivo: Path) -> None:
    output = output.resolve(strict=True)
    requeridos = ('config.json', 'static/index.html', 'static/ver-publicacion.html',
                  'static/descargas/SHA256SUMS.txt', 'functions/api/cutgc.func/.vc-config.json',
                  'functions/cutgc-upload.func/.vc-config.json')
    if not all((output / nombre).is_file() for nombre in requeridos):
        raise ValueError('Faltan estáticos, descargas, gateway o middleware del producto integrado.')
    if {p.name for p in output.iterdir()} - {'config.json', 'static', 'functions', 'builds.json'}:
        raise ValueError('La carpeta Build Output contiene entradas no reconocidas.')
    if (output / 'static/ensayo-frio.html').exists():
        raise ValueError('Este empaquetador requiere el estudio completo de producción.')
    comprobar_enrutamiento(output)
    # Los datos de proyecto, enlaces locales y variables quedan fuera por construcción.
    with tempfile.TemporaryDirectory(dir=archivo.parent) as folder:
        tmp = Path(folder)
        fuentes = tmp / 'fuentes'
        preparar(fuentes, entrega)
        release = json.loads((fuentes / 'release-native/binarios.json').read_bytes())
        if release['origen'] != 'https://cutgc-estudio.vercel.app':
            raise ValueError('El paquete exige el dominio canónico del estudio.')
        estaticos = output / 'static'
        if hashlib.sha256((estaticos / 'index.html').read_bytes()).hexdigest() != release['index_html_sha256']:
            raise ValueError('El índice del Build Output no coincide con los instaladores.')
        if json.loads((estaticos / 'cutgc-servicio.json').read_bytes())['origin'] != release['origen']:
            raise ValueError('El origen servido difiere de la entrega nativa.')
        for sistema in ('android', 'windows'):
            binario = release[sistema]
            if hashlib.sha256((estaticos / 'descargas' / binario['nombre']).read_bytes()).hexdigest() != binario['sha256']:
                raise ValueError('La descarga de ' + sistema + ' no coincide con la entrega de fuentes.')
        gateway = output / 'functions/api/cutgc.func'
        for nombre in ('index.mjs', 'gateway.mjs', 'sandbox.mjs', 'wif.mjs', 'recursos-fijados.mjs', 'huellas-recursos.json'):
            if (gateway / nombre).read_bytes() != (fuentes / 'vercel/backend' / nombre).read_bytes():
                raise ValueError('El gateway debe recompilarse con las fuentes actuales: ' + nombre)
        for nombre in ('ensayo_acceso.py', 'overlay-frio.mjs', 'frio.mjs'):
            if (gateway / nombre).exists():
                raise ValueError('El gateway contiene módulos del candidato frío.')
        entradas = {p.relative_to(fuentes).as_posix(): p for p in fuentes.rglob('*') if p.is_file()}
        for item in sorted(output.rglob('*')):
            if item.is_symlink() or not (item.is_file() or item.is_dir()):
                raise ValueError('El output requiere archivos y directorios propios.')
            if item.is_file():
                entradas['.vercel/output/' + item.relative_to(output).as_posix()] = item
        # La CLI oficial comprueba target al leer builds.json antes de admitir --prebuilt.
        metadato = '.vercel/output/builds.json'
        if metadato not in entradas:
            metadata_local = tmp / 'builds.json'
            metadata_local.write_text('{"target":"production"}\n', encoding='utf-8')
            entradas[metadato] = metadata_local
        if json.loads(entradas[metadato].read_bytes()).get('target') != 'production':
            raise ValueError('El destino del Build Output debe ser producción.')
        sumas = []
        temporal = tmp / 'paquete'
        with (temporal.open('wb') as stream, gzip.GzipFile(filename='', mode='wb', fileobj=stream, mtime=0) as gz,
              tarfile.open(fileobj=gz, mode='w', format=tarfile.GNU_FORMAT) as tar):
            for nombre, ruta in sorted(entradas.items()):
                datos = ruta.read_bytes()
                sumas.append(f'{hashlib.sha256(datos).hexdigest()}  {nombre}\n')
                agregar(tar, nombre, datos)
            agregar(tar, 'SHA256SUMS', ''.join(sumas).encode())
        os.replace(temporal, archivo)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='Raíz .vercel/output del producto ya compilado.')
    parser.add_argument('entrega', type=Path, help='Directorio con binarios.json y los dos instaladores.')
    parser.add_argument('archivo', type=Path, help='Archivo .tar.gz resultante.')
    args = parser.parse_args()
    archivar(args.output, args.entrega, args.archivo)
