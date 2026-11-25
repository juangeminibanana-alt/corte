from __future__ import annotations

import tempfile
import unittest
from urllib.parse import quote, urlsplit
from unittest.mock import Mock

import requests
from urllib3._collections import HTTPHeaderDict
from werkzeug.security import generate_password_hash

from cloud.app import Settings, create_app as create_backend
from cloud.gateway import GatewaySettings, create_app as create_gateway
from creatorhub.api.rutas import DespachadorHub
from creatorhub.comun import epoch_de_fecha_local


class StorePathTests(unittest.TestCase):
    def test_store_keys_round_trip_across_gateway_and_backend(self):
        base = 'https://corte-test.web.app'
        password = 'synthetic-password-only-for-tests'
        with tempfile.TemporaryDirectory() as workdir:
            settings = Settings(base, 'synthetic-session-secret-' * 2,
                                generate_password_hash(password), workdir, workdir)
            hub = Mock()
            hub.reloj.ahora.return_value = epoch_de_fecha_local('2026-11-18')
            hub.despachador = DespachadorHub(hub)
            hub.analitica.tienda_detalle.side_effect = lambda key, filters: {
                'key': key, 'filters': filters,
            }
            hub.analitica.tiendas.return_value = {'tiendas': []}
            backend = create_backend(settings, hub).test_client()

            def call_backend(method, url, *, data, headers, **_kwargs):
                prepared = requests.Request(method, url).prepare().url
                parts = urlsplit(prepared)
                query = '?' + parts.query if parts.query else ''
                result = backend.open(parts.path + query, method=method, base_url=base,
                                      data=data, headers=headers)
                raw_headers = HTTPHeaderDict(result.headers)
                return Mock(status_code=result.status_code, headers=result.headers,
                            raw=Mock(headers=raw_headers,
                                     stream=Mock(return_value=iter([result.data]))))

            transport = Mock()
            transport.request.side_effect = call_backend
            gateway = create_gateway(
                GatewaySettings('http://10.73.0.10:8080', base), transport,
            ).test_client()
            login = gateway.post('/api/cloud/login', base_url=base, json={'password': password},
                                 headers={'Origin': base, 'X-CH-Hub': '1'})
            self.assertEqual(login.status_code, 200)

            for key in ('value chic', 'taller/a?b%c#d', 'tienda%2Faparte', '/taller//',
                        'diseño de México', 'mercado a/../b'):
                with self.subTest(key=key):
                    encoded = quote(key, safe='')
                    response = gateway.get(f'/api/tiendas/{encoded}?desde=2026-11-01', base_url=base)
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json, {'key': key, 'filters': {'desde': '2026-11-01'}})
            self.assertEqual(gateway.get('/api/tiendas', base_url=base).json, {'tiendas': []})
            self.assertEqual(gateway.get('/api/muestras/123%2F456', base_url=base).status_code, 404)
