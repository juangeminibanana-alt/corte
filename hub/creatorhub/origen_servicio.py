"""Origen que autoriza la distribución de CUTGC. La cuenta y el navegador no pueden cambiarlo."""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

_POLITICA = json.loads(Path(__file__).with_name('origen-servicio.json').read_text(encoding='utf-8'))
HISTORICO = _POLITICA['historico']
_PATRON = re.compile(_POLITICA['patron'])


def validar(origen: object) -> str:
    if not isinstance(origen, str) or len(origen) > 261 or not _PATRON.fullmatch(origen):
        raise ValueError('CUTGC_WEB_ORIGIN debe ser un origen HTTPS fijo de producción, sin puerto ni ruta.')
    return origen


def origen_del_bundle(carpeta: Path) -> str:
    marcador = carpeta / 'cutgc-servicio.json'
    if not marcador.exists():  # Bundles anteriores a la configuración del origen.
        return HISTORICO
    return validar(json.loads(marcador.read_text(encoding='utf-8'))['origin'])


if getattr(sys, 'frozen', False):
    ORIGEN = validar(getattr(sys, '_cutgc_origen_empaquetado', None))
    if ORIGEN != origen_del_bundle(Path(sys._MEIPASS) / 'ui'):
        raise ValueError('El origen de la interfaz instalada no coincide con el de este ejecutable.')
else:
    ORIGEN = validar(os.environ.get('CUTGC_WEB_ORIGIN') or HISTORICO)
HOST = urlsplit(ORIGEN).hostname
