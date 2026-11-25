"""Adjuntos raster de Codex. Los binarios permanecen en el almacén privado del chat."""
from __future__ import annotations

import base64
import binascii
from dataclasses import dataclass
import hashlib
from io import BytesIO
import uuid

from cloud.ia_planes import invalido


MAX_IMAGENES = 4
MAX_IMAGEN = 6 * 1024 * 1024
MAX_TOTAL = 10 * 1024 * 1024
# Base64 del lote, texto del turno y cabecera JSON, bajo el límite de 20 MiB del gateway.
MAX_CUERPO = 15 * 1024 * 1024
FORMATOS = {'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WEBP'}


@dataclass(frozen=True)
class Imagen:
    mime: str
    ancho: int
    alto: int
    huella: str
    datos: bytes


def dimensiones(datos, mime):
    from PIL import Image
    try:
        with Image.open(BytesIO(datos), formats=[FORMATOS[mime]]) as imagen:
            ancho, alto = imagen.size
            if (max(ancho, alto) > 8192 or ancho * alto > 16_000_000
                    or getattr(imagen, 'n_frames', 1) != 1):
                raise invalido('La imagen debe ser estática y de hasta 16 megapíxeles.')
            imagen.verify()
        # verify() comprueba los contenedores; load() también detecta píxeles truncados.
        with Image.open(BytesIO(datos), formats=[FORMATOS[mime]]) as imagen:
            imagen.load()
        return ancho, alto
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as exc:
        raise invalido('El archivo de imagen está dañado o no coincide con su formato.') from exc


def validar(entradas):
    if not isinstance(entradas, list) or len(entradas) > MAX_IMAGENES:
        raise invalido('Adjunta hasta cuatro imágenes por respuesta.')
    recibidas, restante = [], MAX_TOTAL
    for entrada in entradas:
        if not isinstance(entrada, dict) or entrada.keys() != {'mime', 'base64'}:
            raise invalido('La imagen necesita su formato y su contenido.')
        mime, codificado = entrada['mime'], entrada['base64']
        if not isinstance(mime, str) or mime not in FORMATOS:
            raise invalido('La imagen debe ser PNG, JPEG o WebP.')
        limite = min(MAX_IMAGEN, restante)
        if not isinstance(codificado, str) or not 0 < len(codificado) <= 4 * ((limite + 2) // 3):
            raise invalido('La imagen o el conjunto de imágenes supera el tamaño permitido.')
        try:
            datos = base64.b64decode(codificado, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise invalido('El contenido de la imagen no es válido.') from exc
        if not datos or len(datos) > limite:
            raise invalido('La imagen o el conjunto de imágenes supera el tamaño permitido.')
        ancho, alto = dimensiones(datos, mime)
        recibidas.append(Imagen(mime, ancho, alto, hashlib.sha256(datos).hexdigest(), datos))
        restante -= len(datos)
    return recibidas


def guardar(db, scope, solicitud, imagenes):
    db.executemany("""INSERT INTO imagenes_codex(scope,solicitud_id,orden,id,mime,ancho,alto,huella,datos)
                      VALUES(?,?,?,?,?,?,?,?,?)""",
                   [(scope, solicitud, orden, str(uuid.uuid4()), i.mime, i.ancho, i.alto, i.huella, i.datos)
                    for orden, i in enumerate(imagenes)])


def coinciden(db, scope, solicitud, imagenes):
    filas = db.execute('SELECT huella FROM imagenes_codex WHERE scope=? AND solicitud_id=? ORDER BY orden',
                       (scope, solicitud))
    return [fila['huella'] for fila in filas] == [i.huella for i in imagenes]
