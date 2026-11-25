"""Importa solo la sesión del usuario de Windows y la cola del espacio confirmado."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import time


def adoptar_sesion(raiz, cache, vault):
    if cache.meta('sesion_flutter_adoptada'):
        return
    secure = Path(raiz, 'flutter_client', 'secure')
    device = secure / 'device.dpapi'
    tombstone = secure / 'device.dpapi.deleted'
    if not device.is_file() and not tombstone.exists():
        return
    cambios = {}
    owner = None
    if not tombstone.exists():
        from ...cripto import dpapi
        try:
            def leer(archivo, key):
                if archivo.stat().st_size > 128 * 1024:
                    raise ValueError('Copia inválida')
                return dpapi.desproteger(archivo.read_bytes(), ('Corte/flutter/native/v1/' + key).encode()).decode()
            raw = json.loads(leer(device, 'corte.nube.dispositivo.v1'))
            owner = leer(secure / 'owner.dpapi', 'corte.nube.propietario.v1')
            if (owner == raw.get('owner_uid') and 0 < len(owner) <= 128
                    and cache.meta('owner_uid') in (None, owner)
                    and re.fullmatch(r'corte_native_v1_[A-Za-z0-9_-]{43}', raw['token'])
                    and re.fullmatch(r'[A-Za-z0-9_-]{16,128}', raw['device_id'])
                    and type(raw['expires_at']) is int and raw['expires_at'] > time.time()):
                cambios = dict(native_token=raw['token'], device_id=raw['device_id'], expires_at=raw['expires_at'])
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            # Un cierre de sesión, un archivo dañado o un dueño distinto requieren reconectar.
            pass
    def reemplazar(d):
        for key in ('native_token', 'device_id', 'expires_at'):
            d.pop(key, None)
        d.update(cambios)
    if cambios:
        cache.meta('owner_uid', owner)
    vault.mutar(reemplazar, True)
    cache.meta('sesion_flutter_adoptada', '1')


def importar_cola(cache, scope, carpeta=None):
    if not isinstance(scope, str) or not re.fullmatch(r'[a-f0-9]{64}', scope):
        return
    clave = 'cola_flutter_' + scope
    if cache.meta(clave):
        return
    if carpeta is None:
        if not os.environ.get('APPDATA'):
            return
        carpeta = Path(os.environ['APPDATA'], 'Corte', 'Corte', 'corte_flutter_data')
    archivo = carpeta / ('corte.data.' + scope + '.outbox.json')
    if not archivo.is_file():
        cache.meta(clave, '1')
        return
    if archivo.stat().st_size > 32 * 1024 * 1024:
        raise ValueError('Cola no válida')
    data = json.loads(archivo.read_bytes())
    if data.get('version') != 1 or data.get('cache_scope') != scope or not isinstance(data.get('ops'), list) or len(data['ops']) > 5000:
        raise ValueError('Cola no válida')
    with cache.db() as db:
        for fila in data['ops']:
            op, estado = fila['op'], fila['estado']
            if estado not in ('pendiente', 'conflicto', 'invalida') or not isinstance(op.get('op_id'), str):
                raise ValueError('Operación no válida')
            prev = db.execute('SELECT op FROM cola_espacio WHERE scope=? AND id=?', (scope, op['op_id'])).fetchone()
            if prev and json.loads(prev[0]) != op:
                raise ValueError('La operación ya existe con otro contenido')
            resultado = fila.get('resultado')
            db.execute('INSERT OR IGNORE INTO cola_espacio(id,op,estado,resultado,scope) VALUES (?,?,?,?,?)', (
                op['op_id'], json.dumps(op, ensure_ascii=False, separators=(',', ':')), estado,
                json.dumps(resultado) if resultado is not None else None, scope))
        db.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (clave, '1'))
