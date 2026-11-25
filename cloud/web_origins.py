"""Orígenes de navegador secundarios que el operador controla. Ninguno por omisión."""
from __future__ import annotations

import re

_DNS_LABEL = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
_HTTPS_ORIGIN = re.compile(r'https://(?:' + _DNS_LABEL + r'\.)+' + _DNS_LABEL)

# Estos inicios dependen de la sesión del navegador en el origen registrado ante TikTok.
OFFICIAL_CONNECTIONS = {
    '/api/auth/link': '/#/ajustes/tiktok',
    '/api/auth/canjear': '/#/ajustes/tiktok',
    '/api/display/conectar': '/#/ajustes/metricas',
    '/api/display/autorizar-gestion': '/#/ajustes/metricas',
    '/api/comunidad/business/autorizar': '/#/ajustes/comunidad',
    '/api/comunidad/shop/autorizar': '/#/ajustes/comunidad',
    '/api/tendencias/conexion/autorizar': '/#/tendencias?conexion=1',
}


def web_origins(setting: str) -> frozenset[str]:
    if not setting:
        return frozenset()
    origins = [part.strip(' ') for part in setting.split(',')]
    if any(not _HTTPS_ORIGIN.fullmatch(origin) or len(origin) > 261 for origin in origins):
        raise ValueError('CORTE_WEB_ORIGINS requiere orígenes HTTPS exactos, sin rutas ni comodines.')
    return frozenset(origins)
