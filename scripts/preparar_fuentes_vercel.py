"""Prepara un directorio de fuentes para desplegar CUTGC con la CLI de Vercel."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import zipfile
from pathlib import Path

from verificar_apps import comprobar

RAIZ = Path(__file__).resolve().parents[1]
DIRECTORIOS = ('ui/src', 'ui/public', 'design-system/assets', 'spec/ui_firmas')
ARCHIVOS = (
    'ui/index.html', 'ui/package.json', 'ui/package-lock.json', 'ui/pnpm-lock.yaml',
    'ui/pnpm-workspace.yaml', 'ui/tsconfig.json', 'ui/tsconfig.firmas.json', 'ui/vite.config.ts',
    'firebase.json', 'version.json', 'vercel.json', 'vercel/package.json', 'vercel/package-lock.json',
    'hub/creatorhub/origen-servicio.json', 'scripts/preparar_vercel.mjs',
    'scripts/empaquetar_gateway_vercel.mjs', 'scripts/empaquetar_middleware_vercel.mjs',
    'scripts/descargas_vercel.py', 'scripts/verificar_apps.py',
    'spec/contrato.ts', 'spec/assets/icon.svg', 'spec/assets/isotipo.svg',
    'spec/assets/logotipo-sobre-claro.svg', 'spec/assets/logotipo.svg',
    'ui/scripts/compilar_visor_publico.mjs', 'ui/scripts/empaquetar_diseno.mjs',
    'ui/scripts/verificar_dist.mjs', 'design-system/index.html', 'design-system/styles.css',
    'design-system/reglas.md', 'design-system/guide.js', 'design-system/tokens.css', 'design-system/tokens.json',
    'vercel/backend/index.mjs', 'vercel/backend/gateway.mjs', 'vercel/backend/sandbox.mjs', 'vercel/backend/wif.mjs', 'vercel/backend/recursos-fijados.mjs', 'vercel/backend/huellas-recursos.json',
    'vercel/backend/cargas-edge.mjs', 'vercel/vigilancia/Dockerfile', 'vercel/vigilancia/vigilar.mjs',
    'vercel/backend/frio.mjs', 'vercel/backend/overlay-frio.mjs', 'cloud/ensayo_acceso.py',
    'vercel/operacion/inventario-google.mjs',
)
EXTENSIONES = {'.tsx', '.ts', '.css', '.svg', '.mjs', '.webp', '.html', '.txt', '.md',
               '.js', '.png', '.ttf', '.json', '.py', '.mp4', '.woff2', '.jpg', '.jpeg',
               '.ico', '.woff', '.avif'}
IGNORADOS = {'dist', 'node_modules', '__pycache__', 'secrets', 'credentials'}


def copiar(relativa: Path, destino: Path) -> None:
    fuente = RAIZ / relativa
    if fuente.is_symlink() or not fuente.resolve().is_relative_to(RAIZ):
        raise ValueError(f'La fuente debe estar en el repositorio: {relativa}')
    salida = destino / relativa
    salida.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(fuente, salida)


def copiar_interfaz_apk(paquete: zipfile.ZipFile, destino: Path) -> None:
    prefijo = 'assets/web/'
    for entrada in paquete.infolist():
        if entrada.is_dir() or not entrada.filename.startswith(prefijo):
            continue
        nombre = entrada.filename[len(prefijo):]
        partes = nombre.split('/')
        if '\\' in nombre or ':' in nombre or any(not p or p.endswith(('.', ' ')) for p in partes):
            raise ValueError(f'Ruta inválida en la interfaz del APK: {nombre}')
        archivo = destino.joinpath(*partes)
        archivo.parent.mkdir(parents=True, exist_ok=True)
        with paquete.open(entrada) as origen, archivo.open('xb') as salida:
            shutil.copyfileobj(origen, salida)


def preparar(destino: Path, entrega: Path | None) -> None:
    destino = destino.resolve()
    if destino.is_relative_to(RAIZ) or RAIZ.is_relative_to(destino):
        raise ValueError('Usa un directorio de despliegue independiente del repositorio.')
    destino.mkdir(parents=True, exist_ok=True)
    if any(p.name != '.vercel' for p in destino.iterdir()):
        raise ValueError('El destino debe estar vacío o contener sólo el enlace .vercel del proyecto.')
    for archivo in ARCHIVOS:
        copiar(Path(archivo), destino)
    inventario = subprocess.check_output(
        ['git', '-C', str(RAIZ), 'ls-files', '--cached', '-z', '--', *DIRECTORIOS])
    for entrada in inventario.split(b'\0'):
        if not entrada:
            continue
        relativa = Path(entrada.decode('utf-8'))
        if any(p.startswith('.') or p in IGNORADOS for p in relativa.parts):
            continue
        if 'galeria' in relativa.parts or 'fixtures' in relativa.parts:
            continue
        if relativa.suffix.lower() not in EXTENSIONES:
            continue
        if 'spec' in relativa.parts and not relativa.name.endswith('.d.ts'):
            continue
        copiar(relativa, destino)
    # El repositorio contiene el Hub completo. Aquí sólo se copió la política que consume Vite.
    # Las reglas de exclusión recursiva del repositorio descartarían también ese archivo al subir.
    (destino / '.vercelignore').write_text(
        '.vercel\n.git\n.gitignore\n.env*\n**/node_modules/\n**/.env*\n**/*.key\n**/*.pem\n', encoding='utf-8')
    (destino / 'package.json').write_text(json.dumps({
        'name': 'cutgc-estudio', 'private': True, 'engines': {'node': '24.x'},
    }, indent=2) + '\n', encoding='utf-8')
    if entrega:
        copiar(Path('scripts/compilar_entrega_vercel.sh'), destino)
        carpeta = destino / 'release-native'
        carpeta.mkdir()
        paquetes = []
        manifiesto = json.loads((entrega / 'binarios.json').read_text(encoding='utf-8'))
        for sistema, sufijo in (('android', '.apk'), ('windows', '.zip')):
            nombre = manifiesto[sistema]['nombre']
            if not nombre.endswith(sufijo) or Path(nombre).name != nombre:
                raise ValueError(f'Nombre de instalador inválido para {sistema}.')
            fuente = entrega / nombre
            if fuente.is_symlink():
                raise ValueError(f'El instalador debe ser un archivo propio de la entrega: {nombre}')
            with fuente.open('rb') as lectura:
                suma = hashlib.sha256()
                for bloque in iter(lambda: lectura.read(1024 * 1024), b''):
                    suma.update(bloque)
            if suma.hexdigest() != manifiesto[sistema]['sha256'].lower():
                raise ValueError(f'El SHA-256 del instalador no coincide para {sistema}.')
            with zipfile.ZipFile(fuente) as paquete:
                candidatos = [n for n in paquete.namelist() if
                              (n == 'assets/web/index.html' if sistema == 'android' else
                               re.fullmatch(r'(?:[^/]+/)*_internal/ui/index\.html', n))]
                if len(candidatos) != 1:
                    raise ValueError(f'Falta el estudio empaquetado para {sistema}.')
                indice = candidatos[0]
                origen = json.loads(paquete.read(indice.removesuffix('index.html') + 'cutgc-servicio.json'))
                if (hashlib.sha256(paquete.read(indice)).hexdigest() != manifiesto['index_html_sha256']
                        or origen.get('origin') != manifiesto['origen']):
                    raise ValueError(f'El índice o el origen del instalador no coincide para {sistema}.')
                if sistema == 'android':
                    copiar_interfaz_apk(paquete, carpeta / 'ui')
            shutil.copyfile(fuente, carpeta / nombre)
            paquetes.append((carpeta / nombre, indice.removesuffix('index.html')))
        comprobar(carpeta / 'ui', paquetes)
        shutil.copyfile(entrega / 'binarios.json', carpeta / 'binarios.json')
        ruta = destino / 'vercel.json'
        config = json.loads(ruta.read_text(encoding='utf-8'))
        config['buildCommand'] = 'bash scripts/compilar_entrega_vercel.sh'
        ruta.write_text(json.dumps(config, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    argumentos = argparse.ArgumentParser(description=__doc__)
    argumentos.add_argument('destino', type=Path)
    argumentos.add_argument('--entrega', type=Path, help='Directorio de binarios.json y sus dos instaladores')
    opciones = argumentos.parse_args()
    preparar(opciones.destino, opciones.entrega)
