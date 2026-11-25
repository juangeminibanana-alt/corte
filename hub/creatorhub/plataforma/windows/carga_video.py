"""Límites de los dos cuerpos de video que el cliente Windows reenvía a CUTGC."""
import re

PARTE = 10 * 1024 * 1024


def limite_archivo(metodo: str, ruta: str) -> int | None:
    if metodo == 'POST' and ruta == '/api/publicaciones/shop/archivo':
        return PARTE + 64 * 1024  # Cabeceras y separadores del formulario del navegador.
    if metodo == 'PUT' and re.fullmatch(r'/api/publicaciones/shop/archivo/[a-f0-9]{40}/partes/[1-9][0-9]?', ruta):
        return PARTE
    return None
