"""Provisiona aplicaciones de producción del operador en las bóvedas de cada creador."""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import re
from typing import Any

from creatorhub.importador_legado import _RE_APP_KEY, _RE_SECRETO
from creatorhub.tiktok_dev.servicio import _RE_CLIENT_KEY, _RE_CLIENT_SECRET


_OPERATOR_ROUTES = {
    ('PUT', '/api/cloud/tiktok/credentials'),
    ('POST', '/api/cloud/tiktok/import'),
    ('POST', '/api/cloud/display/import'),
    ('PUT', '/api/display/credenciales'),
    ('POST', '/api/publicaciones/shop/conexion/configurar'),
    ('PUT', '/api/credenciales/app-secret'),
    ('POST', '/api/credenciales/importar'),
    ('POST', '/api/credenciales/legado/borrar'),
}


def operator_credentials_route(method: str, path: str) -> bool:
    return (method.upper(), path.rstrip('/')) in _OPERATOR_ROUTES


class CreatorIntegrations:
    """Catálogo de aplicaciones expresamente aprobadas para creadores externos.

    El archivo se monta en el servidor. Se lee una vez en el arranque y los valores
    nunca se devuelven al cliente. La ausencia de configuración deja las altas en espera.
    """

    def __init__(self, manifest: dict[str, Any] | None = None) -> None:
        self._apps: dict[str, dict[str, str]] = {}
        self._manage = False
        if manifest is None:
            return
        apps = manifest.get('apps') if isinstance(manifest, dict) else None
        if (not isinstance(apps, dict) or set(manifest) != {'environment', 'approved_for_external_creators', 'apps'}
                or manifest['environment'] != 'production' or manifest['approved_for_external_creators'] is not True
                or not set(apps) <= {'shop', 'display', 'publication'}):
            raise ValueError('Manifiesto de integraciones de producción inválido.')
        for name, app in apps.items():
            display = name == 'display'
            key, secret = ('client_key', 'client_secret') if display else ('app_key', 'app_secret')
            key_pattern, secret_pattern = (_RE_CLIENT_KEY, _RE_CLIENT_SECRET) if display else (_RE_APP_KEY, _RE_SECRETO)
            if (not isinstance(app, dict) or not {key, secret} <= set(app)
                    or set(app) - {key, secret} - ({'video_manage'} if display else set())
                    or not isinstance(app[key], str) or not key_pattern.fullmatch(app[key])
                    or not isinstance(app[secret], str) or not secret_pattern.fullmatch(app[secret])
                    or type(app.get('video_manage', False)) is not bool):
                raise ValueError('La definición de una aplicación de producción es inválida.')
            self._apps[name] = {key: app[key], secret: app[secret]}
            if display:
                self._manage = app.get('video_manage', False)
        if ('shop' in self._apps and 'publication' in self._apps
                and self._apps['shop']['app_key'] == self._apps['publication']['app_key']):
            raise ValueError('Las dos aplicaciones de TikTok Shop deben ser distintas.')

    @classmethod
    def from_environment(cls) -> CreatorIntegrations:
        path = os.environ.get('CORTE_CREATOR_INTEGRATIONS_FILE')
        value = os.environ.get('CORTE_CREATOR_INTEGRATIONS_JSON')
        if value is None and not path:
            return cls()
        try:
            if value is not None:
                data = value.encode('utf-8')
            else:
                with Path(path).open('rb') as f:
                    data = f.read(16385)
            if len(data) > 16384:
                raise ValueError('Manifiesto demasiado grande.')
            return cls(json.loads(data))
        except (OSError, ValueError):
            logging.getLogger(__name__).warning('La configuración de apps para creadores no está disponible.')
            return cls()

    def _prepare_app(self, name: str, vault: Any) -> bool:
        pair = self._apps.get(name)
        if not pair or vault is None:
            return False
        key = 'client_key' if name == 'display' else 'app_key'
        # Leer y escribir bajo el mismo candado evita invalidar por duplicado intentos OAuth.
        with vault.candado:
            stored = vault.leer()
            if stored.get(key) and stored[key] != pair[key]:
                return False
            if not stored.get(key) and any(stored.get(k) for k in ('access_token', 'refresh_token', 'open_id', 'pendiente')):
                return False
            if not all(stored.get(field) == value for field, value in pair.items()):
                vault.mutar(lambda current: current.update(pair), cambia_credenciales=True)
        return True

    def prepare(self, hub: Any) -> dict[str, bool]:
        space = getattr(getattr(hub, 'op', None), 'espacio_nube', None)
        if not isinstance(space, str) or not re.fullmatch('[a-f0-9]{64}', space):
            raise ValueError('Se requiere un espacio aislado de creador.')
        with hub._candado_mutacion:
            pedidos = self._prepare_app('shop', hub.boveda)
            metricas = self._prepare_app('display', getattr(getattr(hub, 'display', None), 'boveda', None))
            secundaria = getattr(getattr(hub, 'conexion_publicacion', None), 'boveda', None)
            publicaciones = pedidos and self._prepare_app('publication', secundaria)
        return {'pedidos': pedidos, 'metricas': metricas, 'publicaciones': publicaciones,
                'gestion_videos': metricas and self._manage}
