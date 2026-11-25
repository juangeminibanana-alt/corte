"""Retorno de Google a CUTGC mediante un listener IPv4 privado y efímero."""
from __future__ import annotations

import base64
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import threading
import time
from urllib.parse import parse_qs, urlencode, urlsplit


_RETORNO = '/cutgc/google/retorno'
_CLAVE = re.compile(r'[A-Za-z0-9_-]{43}')


def abrir_edge(url: str) -> None:
    """Abre el navegador completo en su propio proceso/perfil normal de Windows."""
    for variable in ('ProgramFiles(x86)', 'ProgramW6432', 'ProgramFiles', 'LOCALAPPDATA'):
        raiz = os.environ.get(variable)
        if raiz:
            ejecutable = Path(raiz, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
            if ejecutable.is_absolute() and ejecutable.is_file():
                subprocess.Popen([str(ejecutable), '--new-window', url], close_fds=True)
                return
    raise FileNotFoundError('Microsoft Edge no está instalado.')


class _SoloLocal(ThreadingHTTPServer):
    allow_reuse_address = False

    def server_bind(self):
        if os.name == 'nt':
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def get_request(self):
        canal, direccion = super().get_request()
        canal.settimeout(3)
        return canal, direccion


class _Retorno(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        # La ruta contiene pruebas de un solo uso y no debe aparecer en ningún log.
        pass

    def do_GET(self):
        intento = self.server.intento
        estado, headers, texto = intento.procesar(self.headers, self.path)
        body = texto.encode('utf-8')
        self.send_response(estado)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
        self.send_header('Content-Length', str(len(body)))
        for nombre, valor in headers:
            self.send_header(nombre, valor)
        self.end_headers()
        if body:
            self.wfile.write(body)


class AccesoGoogleWindows:
    def __init__(self, origen: str, avisar):
        self.verifier = secrets.token_urlsafe(32)
        self.state = secrets.token_urlsafe(32)
        self._inicio = '/cutgc/google/inicio/' + secrets.token_urlsafe(32)
        self._cookie = 'cutgc_' + secrets.token_hex(8) + '=' + secrets.token_urlsafe(32)
        self._identificado = False
        self.resultado: str | None = None
        self.vence = time.monotonic() + 300
        self._avisar = avisar
        self._fin = threading.Event()
        self._lock = threading.Lock()
        self._server = _SoloLocal(('127.0.0.1', 0), _Retorno)
        self._server.intento = self
        self._server.timeout = 0.3
        self._host = '127.0.0.1:' + str(self._server.server_port)
        self.url_inicio = 'http://' + self._host + self._inicio
        challenge = base64.urlsafe_b64encode(sha256(self.verifier.encode('ascii')).digest()).decode('ascii').rstrip('=')
        self._destino = origen + '/acceso-windows#' + urlencode({
            'port': self._server.server_port, 'state': self.state, 'challenge': challenge})
        self._thread = threading.Thread(target=self._escuchar, name='CUTGC-retorno-Google', daemon=True)
        self._thread.start()

    def _escuchar(self):
        try:
            while not self._fin.is_set() and time.monotonic() < self.vence:
                self._server.handle_request()
        finally:
            self._server.server_close()
            self._avisar()

    def cerrar(self):
        self._fin.set()

    def procesar(self, headers, ruta):
        if (headers.get_all('Host') != [self._host] or self._fin.is_set()
                or time.monotonic() >= self.vence or len(ruta) > 4096):
            return 400, [], 'Solicitud no válida.'
        with self._lock:
            if ruta == self._inicio and not self._identificado:
                self._identificado = True
                cookie = self._cookie + '; Path=' + _RETORNO + '; HttpOnly; SameSite=Lax; Max-Age=300'
                return 302, [('Location', self._destino), ('Set-Cookie', cookie)], ''
            ubicacion = urlsplit(ruta)
            if ubicacion.path != _RETORNO or ubicacion.scheme or ubicacion.netloc or ubicacion.fragment:
                return 404, [], 'Esta página no está disponible.'
            cookies = [c.strip() for h in headers.get_all('Cookie', []) for c in h.split(';')]
            if not self._identificado or self._cookie not in cookies or self.resultado is not None:
                return 403, [], 'Abre el acceso desde CUTGC en este equipo.'
            try:
                datos = parse_qs(ubicacion.query, keep_blank_values=True, strict_parsing=True, max_num_fields=2)
            except ValueError:
                return 400, [], 'Solicitud no válida.'
            if datos.get('state') != [self.state]:
                return 403, [], 'Este acceso pertenece a otro intento.'
            if set(datos) == {'state', 'code'} and len(datos['code']) == 1 and _CLAVE.fullmatch(datos['code'][0]):
                self.resultado = datos['code'][0]
                texto = 'Puedes volver a CUTGC. Estamos verificando tu cuenta.'
            elif set(datos) == {'state', 'error'} and datos['error'] == ['cancelled']:
                self.resultado = 'cancelled'
                texto = 'Se canceló el acceso. Puedes volver a CUTGC.'
            else:
                return 400, [], 'Solicitud no válida.'
            self._avisar()
            return 200, [('Set-Cookie', self._cookie.split('=')[0] + '=; Path=' + _RETORNO
                          + '; Max-Age=0; HttpOnly; SameSite=Lax')], texto
