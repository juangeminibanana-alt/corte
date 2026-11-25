"""Autentica el salto desde el gateway antes de resolver cualquier ruta de Flask."""
from __future__ import annotations

import hmac
import ipaddress
import os
from urllib.parse import urlsplit

from cloud.app import Settings, create_app


def shared_secret() -> bytes:
    secret = os.environ.get('CORTE_VERCEL_RUNTIME_SECRET', '')
    if not 32 <= len(secret) <= 256 or not secret.isascii() or not secret.isprintable() or secret.strip() != secret:
        raise ValueError('Configura CORTE_VERCEL_RUNTIME_SECRET con un secreto ASCII de 32 a 256 caracteres.')
    return secret.encode('ascii')


class GatewayOnly:
    def __init__(self, app, secret: bytes, public_url: str):
        self.app = app
        self.secret = secret
        self.public = urlsplit(public_url)

    def __call__(self, environ, start_response):
        received = environ.pop('HTTP_X_CORTE_RUNTIME_SECRET', '')
        if not received.isascii() or not hmac.compare_digest(received.encode('ascii'), self.secret):
            start_response('403 Forbidden', [('Content-Length', '0'), ('Cache-Control', 'no-store')])
            return []
        address = environ.pop('HTTP_X_CORTE_CLIENT_IP', '')
        try:
            environ['REMOTE_ADDR'] = str(ipaddress.ip_address(address))
        except ValueError:
            environ['REMOTE_ADDR'] = '127.0.0.1'
        for key in tuple(environ):
            if (key.startswith(('HTTP_X_FORWARDED_', 'HTTP_X_VERCEL_', 'HTTP_X_GOOG_', 'HTTP_X_FIREBASE_'))
                    or key in ('HTTP_FORWARDED', 'HTTP_X_REAL_IP', 'HTTP_PROXY', 'REMOTE_USER')):
                del environ[key]
        environ['HTTP_HOST'] = self.public.netloc
        environ['SERVER_NAME'] = self.public.hostname
        environ['SERVER_PORT'] = str(self.public.port or (443 if self.public.scheme == 'https' else 80))
        environ['wsgi.url_scheme'] = self.public.scheme
        return self.app(environ, start_response)


def application():
    secret = shared_secret()
    settings = Settings.from_env()
    return GatewayOnly(create_app(settings), secret, settings.public_url)
