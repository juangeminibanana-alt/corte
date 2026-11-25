"""Recupera únicamente los resultados de generación nativa del turno de Codex."""
import base64
import binascii
from io import BytesIO
import os
from pathlib import Path
import re

from PIL import Image


MIB = 1024 * 1024
MAX_IMAGENES = 4
_MAX_ORIGEN = 32 * MIB
_FORMATOS = {'PNG': 'image/png', 'JPEG': 'image/jpeg', 'WEBP': 'image/webp'}


def _leer_archivo(item, hilo, raiz):
    # El transporte ya verificó el hilo, el proyecto y la identidad del usuario.
    # Nunca interpretamos como rutas los mensajes, el prompt revisado ni inputImages.
    carpeta = raiz.resolve() / 'generated_images' / hilo
    if not carpeta.is_dir() or carpeta.resolve() != carpeta:
        return None
    if item.get('savedPath'):
        rutas = [Path(item['savedPath'])]
    else:
        ident = item.get('id', '')
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,150}', ident):
            return None
        rutas = [carpeta / (ident + ext) for ext in ('.png', '.jpg', '.jpeg', '.webp')]
    for ruta in rutas:
        if (ruta.parent != carpeta or ruta.suffix.lower() not in ('.png', '.webp', '.jpeg', '.jpg')
                or ruta.resolve() != ruta or not ruta.is_file() or ruta.stat().st_size > _MAX_ORIGEN):
            continue
        with ruta.open('rb') as archivo:
            datos = archivo.read(_MAX_ORIGEN + 1)
        if 0 < len(datos) <= _MAX_ORIGEN:
            return datos
    return None


def _original(item, hilo, raiz):
    resultado = item.get('result')
    if isinstance(resultado, str) and resultado:
        if resultado.startswith('data:image/'):
            cabecera, separador, resultado = resultado.partition(',')
            if not separador or cabecera not in {f'data:{tipo};base64' for tipo in _FORMATOS.values()}:
                resultado = ''
        if 0 < len(resultado) <= 4 * ((_MAX_ORIGEN + 2) // 3):
            try:
                return base64.b64decode(resultado, validate=True)
            except (binascii.Error, ValueError):
                pass
    return _leer_archivo(item, hilo, raiz)


def _adjunto(datos, presupuesto):
    with Image.open(BytesIO(datos), formats=list(_FORMATOS)) as vista:
        formato, ancho, alto = vista.format, *vista.size
        if ancho * alto > 32_000_000 or getattr(vista, 'n_frames', 1) != 1:
            raise ValueError('Dimensiones de imagen no admitidas.')
        vista.verify()
    mime = _FORMATOS[formato]
    with Image.open(BytesIO(datos), formats=[formato]) as origen:
        origen.load()
        if len(datos) > presupuesto or max(ancho, alto) > 8192 or ancho * alto > 16_000_000:
            origen.thumbnail((3072, 3072))
            destino = BytesIO()
            origen.save(destino, format='WEBP', quality=88)
            datos = destino.getvalue()
            mime = 'image/webp'
            if len(datos) > presupuesto:
                raise ValueError('La imagen excede el tamaño de entrega.')
    return {'mime': mime, 'base64': base64.b64encode(datos).decode('ascii')}, len(datos)


def imagenes_del_turno(turno, hilo):
    elementos = [i for i in turno['items'] if i['type'] == 'imageGeneration'
                 and i.get('status') == 'completed' and not i.get('failure')]
    raiz = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex')
    imagenes, omitidas = [], max(0, len(elementos) - MAX_IMAGENES)
    disponible = 10 * MIB
    for indice, item in enumerate(elementos[:MAX_IMAGENES]):
        try:
            original = _original(item, hilo, raiz)
            if not original:
                raise ValueError('Imagen sin un resultado local.')
            restantes = min(len(elementos), MAX_IMAGENES) - indice
            imagen, peso = _adjunto(original, min(6 * MIB, disponible // restantes))
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            omitidas += 1
        else:
            disponible -= peso
            imagenes.append(imagen)
    return imagenes, omitidas
