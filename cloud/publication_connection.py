"""Configuración web de la aplicación de publicación vinculada al creador de pedidos."""
from __future__ import annotations

import hmac
import re
from typing import Any, Callable
from urllib.parse import parse_qs, urlsplit

from flask import Blueprint, Response, g, jsonify, redirect, request

from creatorhub.errores import ErrorDominio
from creatorhub.pagina_estado import pagina_estado


BASE = '/api/publicaciones/shop/conexion'
CALLBACK = '/oauth/shop/publicacion'
AJUSTES = '/#/ajustes/tiktok'


def pagina_retorno(titulo: str, mensaje: str, status: int) -> Response:
    contenido = pagina_estado(titulo, mensaje, correcto=status == 200)
    boton = (f'<p><a href="{AJUSTES}" style="display:inline-flex;align-items:center;min-height:44px;'
             'padding:0 16px;border:1px solid var(--ink);border-radius:8px;color:var(--ink);font-weight:600">'
             'Volver a Ajustes</a></p>').encode('utf-8')
    return Response(contenido.replace(b'</section>', boton + b'</section>', 1), status=status, mimetype='text/html')


def install_publication_connection(app: Any, hub: Any, public_url: str,
                                   scopes: Callable[..., dict[str, str]],
                                   remember_web: Callable[[str], None] | None = None) -> None:
    bp = Blueprint('publication_connection', __name__)

    def check_owner_scope() -> str:
        expected = request.headers.get('X-Corte-Cache-Scope', '')
        creator = hub.boveda.leer().get('open_id')
        current = scopes(getattr(g, 'firebase_claims', None), creator).get('cache_scope')
        if not current or not re.fullmatch(r'[a-f0-9]{64}', expected) or not hmac.compare_digest(current, expected):
            raise ErrorDominio('cuenta_cambio_sin_aplicar',
                               'Actualiza la cuenta de pedidos antes de vincular la de publicación.', http=409)
        return current

    def service() -> Any:
        connection = getattr(hub, 'conexion_publicacion', None)
        if connection is None:
            raise ErrorDominio('no_disponible', 'La conexión de publicación requiere CUTGC en la nube.', http=409)
        return connection

    def state() -> Any:
        return jsonify({**service().estado(), 'redirect_uri': public_url + CALLBACK})

    def payload(*fields: str) -> dict:
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != set(fields):
            raise ErrorDominio('parametros_invalidos', 'Revisa los datos de la conexión.', http=422)
        if 'confirmar' in fields and data['confirmar'] is not True:
            raise ErrorDominio('confirmacion_requerida', 'Confirma la operación para continuar.', http=422)
        return data

    @bp.errorhandler(ErrorDominio)
    def domain_error(exc: ErrorDominio) -> Any:
        return jsonify(exc.a_respuesta(hub.secretos_vivos())), exc.http

    @bp.after_request
    def mostrar_reintento(response: Response) -> Response:
        if request.endpoint == 'publication_connection.callback' and response.status_code == 401:
            return pagina_retorno('Revisa la conexión', 'Vuelve a Ajustes en la computadora que usaste para autorizar. '
                                  'Si hay una cuenta pendiente, confírmala. Si el enlace venció, genera uno nuevo.', 401)
        return response

    @bp.get(BASE)
    def status() -> Any:
        with hub._candado_mutacion:
            check_owner_scope()
            return state()

    @bp.post(BASE + '/configurar')
    def configure() -> Any:
        data = payload('app_key', 'app_secret')
        with hub._candado_mutacion:
            check_owner_scope()
            service().configurar(data['app_key'], data['app_secret'])
            return state()

    @bp.post(BASE + '/autorizar')
    def authorize() -> Any:
        payload()
        with hub._candado_mutacion:
            requester = check_owner_scope()
            actor = getattr(g, 'native_actor', None)
            result = service().autorizar(requester, desde_web=actor is None)
            if actor or remember_web:
                values = parse_qs(urlsplit(result['url']).query, max_num_fields=16).get('state', [])
                if len(values) != 1:
                    raise ErrorDominio('conexion_no_disponible', 'Vuelve a iniciar la conexión desde CUTGC.', http=503)
                if actor:
                    app.extensions['corte_native'].register_callback(values[0], CALLBACK, actor['device_id'])
                elif remember_web:
                    remember_web(values[0])
            return jsonify(result)

    @bp.get(CALLBACK)
    def callback() -> Any:
        args = request.args
        if ('error' in args or len(args) > 16 or len(args.getlist('state')) != 1 or len(args.getlist('code')) != 1
                or not args['state'] or not args['code'] or len(args['state']) > 256 or len(args['code']) > 4096):
            msg = ('La autorización se canceló en TikTok.' if args.get('error') else
                   'TikTok no devolvió una autorización válida. Vuelve a iniciar la conexión desde CUTGC.')
            return pagina_retorno('Revisa la conexión', msg, 400)
        try:
            with hub._candado_mutacion:
                claims = getattr(g, 'firebase_claims', None)
                requester = scopes(claims, hub.boveda.leer().get('open_id')).get('cache_scope')
                if not requester and not getattr(g, 'publication_web_return', False):
                    raise ErrorDominio('sesion_requerida', 'Vuelve a iniciar la conexión desde CUTGC.', 401)
                recibo = service().callback(args['code'], args['state'], requester)
        except ErrorDominio as exc:
            return pagina_retorno('Revisa la conexión', exc.a_respuesta(hub.secretos_vivos())['error']['mensaje'], exc.http)
        if recibo == 'confirmada':
            return pagina_retorno('Cuenta confirmada', 'Ya confirmaste la cuenta de publicaciones en CUTGC.', 200)
        if recibo == 'pendiente' or getattr(g, 'publication_web_return', False):
            return pagina_retorno('Autorización recibida',
                                  'Vuelve a CUTGC en tu computadora para revisar y confirmar la conexión.', 200)
        return redirect(AJUSTES, code=303)

    @bp.post(BASE + '/confirmar')
    def confirm() -> Any:
        data = payload('id', 'confirmar')
        with hub._candado_mutacion:
            requester = check_owner_scope()
            service().confirmar(data['id'], requester)
            return state()

    @bp.post(BASE + '/desconectar')
    def disconnect() -> Any:
        payload('confirmar')
        with hub._candado_mutacion:
            check_owner_scope()
            service().desconectar()
            return state()

    app.register_blueprint(bp)
