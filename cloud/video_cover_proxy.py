"""Entrega miniaturas de video de los CDN de TikTok desde el origen de CUTGC."""
from functools import lru_cache
from io import BytesIO
from time import monotonic

from flask import Response
from PIL import Image, ImageOps

from creatorhub.errores import ErrorDominio
from creatorhub.imagenes.claves import ErrorImagen
from creatorhub.imagenes.descarga import DescargadorHttps


_download = DescargadorHttps(max_bytes=4 * 1024 * 1024, espera_conexion=2.5, espera_lectura=2.5, limite_total=5)


@lru_cache(maxsize=128)
def _thumbnail(url: str, period: int) -> bytes:
    # El periodo limita la antigüedad si el CDN cambia la portada bajo la misma URL.
    raw = _download(url)
    with Image.open(BytesIO(raw), formats=['JPEG', 'PNG', 'WEBP', 'GIF']) as image:
        if image.width * image.height > 16_000_000:
            raise ValueError('Dimensiones de portada no válidas')
        image.draft('RGB', (560, 560))
        image.thumbnail((560, 560), Image.Resampling.LANCZOS)
        with ImageOps.exif_transpose(image) as oriented:
            with oriented.convert('RGB') as rgb:
                out = BytesIO()
                rgb.save(out, format='JPEG', quality=84)
                return out.getvalue()


def image_response(url: str) -> Response:
    try:
        data = _thumbnail(url, int(monotonic() // 600))
    except (ErrorImagen, OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise ErrorDominio('portada_no_disponible', 'TikTok no pudo entregar la portada de este video.', http=404) from None
    return Response(data, mimetype='image/jpeg', headers={
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    })
