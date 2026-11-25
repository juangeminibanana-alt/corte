"""Publica los binarios comprobados para el mismo estudio en el directorio de salida de Vercel."""
import hashlib
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

from verificar_apps import comprobar


def preparar(raiz, release, estaticos, origen):
    politica = json.loads((raiz / 'hub/creatorhub/origen-servicio.json').read_text(encoding='utf-8'))
    if not re.fullmatch(politica['patron'], origen) or origen == politica['historico']:
        raise ValueError('Las descargas requieren CUTGC_WEB_ORIGIN con el dominio HTTPS estable del proyecto Vercel.')
    version = json.loads((raiz / 'version.json').read_text(encoding='utf-8'))['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('La versión de la entrega debe tener el formato x.y.z.')
    dist = raiz / 'ui/dist'
    if json.loads((dist / 'cutgc-servicio.json').read_text(encoding='utf-8'))['origin'] != origen:
        raise ValueError('El sitio compilado y el origen seleccionado no coinciden.')

    manifest = json.loads((release / 'binarios.json').read_text(encoding='utf-8'))
    descargas = estaticos / 'descargas'
    descargas.mkdir()
    paquetes = []
    enlaces = []
    sumas = []
    for plataforma, extension, etiqueta in [('android', '.apk', 'Descargar APK'), ('windows', '.zip', 'Descargar para Windows')]:
        entrada = manifest[plataforma]
        nombre = entrada['nombre']
        if (not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', nombre)
                or not nombre.lower().endswith(extension)
                or not re.search(r'(?<![\d.])' + re.escape(version) + r'(?!\d|\.\d)', nombre)):
            raise ValueError(f'El archivo de {plataforma} debe llevar la versión {version} y terminar en {extension}.')
        archivo = descargas / nombre
        shutil.copyfile(release / nombre, archivo)
        with archivo.open('rb') as f:
            digest = hashlib.sha256()
            for bloque in iter(lambda: f.read(1024 * 1024), b''):
                digest.update(bloque)
            sha = digest.hexdigest()
        if sha != entrada['sha256'].lower():
            raise ValueError(f'El SHA-256 de {nombre} no coincide con binarios.json.')
        with zipfile.ZipFile(archivo) as z:
            marcadores = [n for n in z.namelist() if
                (n == 'assets/web/cutgc-servicio.json' if plataforma == 'android' else
                 re.fullmatch(r'(?:[^/]+/)*_internal/ui/cutgc-servicio\.json', n))]
            if len(marcadores) != 1 or json.loads(z.read(marcadores[0]))['origin'] != origen:
                raise ValueError(f'El instalador {nombre} debe incluir el marcador del mismo dominio.')
        prefijo = marcadores[0][:-len('cutgc-servicio.json')]
        paquetes.append((archivo, prefijo))
        if plataforma == 'android' and re.search(r'[-_.](?:dev|debug)[-_.]', nombre, flags=re.I):
            etiqueta = 'Descargar APK de desarrollo'
        if plataforma == 'windows' and re.search(r'[-_.]candidato[-_.]', nombre, flags=re.I):
            etiqueta = 'Descargar candidato para Windows'
        enlaces.append(f'<a class="button" href="/descargas/{nombre}" download>{etiqueta}</a>')
        sumas.append(f'{sha}  {nombre}')

    comprobar(dist, paquetes)
    (descargas / 'SHA256SUMS.txt').write_text('\n'.join(sumas) + '\n', encoding='ascii')
    enlaces.append('<a href="/descargas/SHA256SUMS.txt">Consultar SHA-256</a>')
    destino = estaticos / 'creadores/index.html'
    pagina = destino.read_text(encoding='utf-8')
    inicio = '<!-- cutgc-descargas-inicio -->'
    fin = '<!-- cutgc-descargas-fin -->'
    if pagina.count(inicio) != 1 or pagina.count(fin) != 1:
        raise ValueError('No se encontró el apartado de descargas en la página de creadores.')
    anterior, contenido = pagina.split(inicio, 1)
    _, posterior = contenido.split(fin, 1)
    destino.write_text(anterior + f'<div><p>CUTGC {version} para Android y Windows de 64 bits.</p>'
                       + '<div class="links">' + ''.join(enlaces) + '</div></div>' + posterior, encoding='utf-8')


if __name__ == '__main__':
    entrega, estaticos, origen = sys.argv[1:]
    preparar(Path(__file__).resolve().parents[1], Path(entrega), Path(estaticos), origen)
