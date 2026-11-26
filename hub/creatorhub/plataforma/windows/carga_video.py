"""Límites de los archivos que el cliente Windows reenvía a CUTGC."""
import re

PARTE = 10 * 1024 * 1024
RUTA_FOTO_COMENTARIO = re.compile(r'/api/comunidad/comentarios/hilos/[A-Za-z0-9._~-]{1,900}/mensajes/foto')
MAX_JSON_FOTO = 6_680_000  # Cinco millones de bytes en base64, más los identificadores del comentario.


def limite_archivo(metodo: str, ruta: str) -> int | None:
    if metodo == 'POST' and ruta == '/api/publicaciones/shop/archivo':
        return PARTE + 64 * 1024  # Cabeceras y separadores del formulario del navegador.
    if metodo == 'PUT' and re.fullmatch(r'/api/publicaciones/shop/archivo/[a-f0-9]{40}/partes/[1-9][0-9]?', ruta):
        return PARTE
    return None
