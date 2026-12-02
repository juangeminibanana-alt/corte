"""Consulta privada de publicaciones asociadas a un SPU en TikTok API for Business."""
from collections import OrderedDict
from concurrent.futures import Future
from hashlib import sha256
import hmac
import json
import re
from threading import Lock
from time import monotonic

from flask import Blueprint, g, jsonify, request

from cloud.video_cover_proxy import image_response
from creatorhub.errores import ErrorDominio
from creatorhub.imagenes.claves import url_permitida


PRODUCTO = re.compile(r'[1-9][0-9]{0,24}')
POST = re.compile(r'[1-9][0-9]{0,21}')
TAMANO = 20


def _invalido():
    return ErrorDominio('proveedor_no_disponible', 'TikTok no entregó una respuesta válida.', 502)


def _lista(data, campo):
    valor = data.get(campo)
    if not isinstance(valor, list):
        raise _invalido()
    return valor


def _id(valor):
    return valor if isinstance(valor, str) and PRODUCTO.fullmatch(valor) else None


def _estado(estado, numero):
    return dict(estado=estado, total=None, pagina=numero, hay_mas=False, videos=[])


def _tiendas_conocidas(hub, producto):
    with hub.almacen.lector() as db:
        filas = db.execute('''SELECT shop_id FROM cumplimientos WHERE product_id=?
                              UNION SELECT shop_id FROM colaboraciones_dirigidas WHERE product_id=?''',
                           (producto, producto))
        return {fila[0] for fila in filas if _id(fila[0])}


def _tienda(cliente, token, anunciante, producto, conocidas):
    datos = cliente._call('gmv_max/store/list/', {'advertiser_id': anunciante}, token=token)
    tiendas = []
    for fila in _lista(datos, 'store_list'):
        if not isinstance(fila, dict):
            raise _invalido()
        if fila.get('is_gmv_max_available') is not True:
            continue
        tienda, bc = _id(fila.get('store_id')), _id(fila.get('store_authorized_bc_id'))
        if not tienda or not bc:
            raise _invalido()
        if tienda in conocidas:
            return (tienda, bc), None
        tiendas.append((tienda, bc))
    if conocidas or not tiendas:
        return None, 'falta_tienda'
    # Una ficha arbitraria puede no tener muestra en CUTGC. Comprobar el ID en el
    # catálogo de cada tienda autorizada evita adivinar la tienda por su nombre.
    for tienda, bc in tiendas:
        datos = cliente._call('store/product/get/', {
            'store_id': tienda, 'bc_id': bc, 'filtering': json.dumps({'item_group_ids': [producto]}),
            'page': 1, 'page_size': 10}, token=token)
        if any(isinstance(f, dict) and f.get('store_id') == tienda and f.get('item_group_id') == producto
               for f in _lista(datos, 'store_products')):
            return (tienda, bc), None
    return None, 'no_disponible'


def _publicacion(fila, producto):
    if not isinstance(fila, dict):
        raise _invalido()
    post = fila.get('item_id')
    anclas = fila.get('spu_id_list')
    if not isinstance(post, str) or not POST.fullmatch(post) or not isinstance(anclas, list) or producto not in anclas:
        return None
    identidad = fila.get('identity_info') or {}
    info = fila.get('video_info') or {}
    if not isinstance(identidad, dict) or not isinstance(info, dict):
        return None
    autor, descripcion, portada = identidad.get('display_name'), fila.get('text'), info.get('video_cover_url')
    return {'id': post, 'autor': autor[:128] if isinstance(autor, str) else '',
            'descripcion': descripcion[:2200] if isinstance(descripcion, str) else '',
            'portada': portada if url_permitida(portada) else None,
            'url': 'https://www.tiktok.com/player/v1/' + post, 'vistas': None}


def _consulta(hub, cliente, token, anunciante, producto, numero):
    lugar, estado = _tienda(cliente, token, anunciante, producto, _tiendas_conocidas(hub, producto))
    if estado:
        return _estado(estado, numero)
    tienda, bc = lugar
    data = cliente._call('gmv_max/video/get/', {
        'advertiser_id': anunciante, 'store_id': tienda, 'store_authorized_bc_id': bc,
        'spu_id_list': json.dumps([producto]), 'need_auth_code_video': 'true',
        'page': numero, 'page_size': TAMANO}, token=token)
    filas, info = _lista(data, 'item_list'), data.get('page_info')
    if not isinstance(info, dict) or len(filas) > TAMANO:
        raise _invalido()
    total, paginas = info.get('total_number'), info.get('total_page')
    if (type(total) is not int or total < 0 or type(paginas) is not int or paginas < 0
            or info.get('page') != numero):
        raise _invalido()
    videos = {}
    for fila in filas:
        video = _publicacion(fila, producto)
        if video:
            videos[video['id']] = video
    if videos:
        with hub.almacen.lector() as db:
            parametros = ','.join('?' for _ in videos)
            propios = db.execute('SELECT video_id FROM videos_tiktok WHERE video_id IN (' + parametros + ') '
                                 'UNION SELECT content_id FROM videos WHERE content_id IN (' + parametros + ')',
                                 tuple(videos) * 2)
            for (propio,) in propios:
                videos.pop(propio, None)
    # El total de GMV incluye todas sus identidades y posibles filas descartadas.
    # Sólo se puede contar el conjunto comprobado cuando cabe en la primera página.
    return dict(estado='disponible', total=len(videos) if numero == 1 and paginas <= 1 else None,
                pagina=numero, hay_mas=numero < paginas, videos=list(videos.values()))


class Paginas:
    def __init__(self):
        self.cache = OrderedDict()
        self.pendientes = {}
        self.lock = Lock()

    def _vigente(self, clave):
        entrada = self.cache.get(clave)
        if entrada:
            if entrada[0] > monotonic():
                self.cache.move_to_end(clave)
                return entrada[1]
            del self.cache[clave]
        return None

    def leer(self, clave, consulta):
        with self.lock:
            valor = self._vigente(clave)
            if valor is not None:
                return valor
            espera = self.pendientes.get(clave)
            if espera is None:
                if len(self.pendientes) >= 4:
                    raise ErrorDominio('servicio_ocupado', 'Hay varias consultas en curso. Inténtalo de nuevo.', 503)
                self.pendientes[clave] = iniciada = Future()
        if espera is not None:
            return espera.result()
        try:
            valor = consulta()
            with self.lock:
                self.cache[clave] = (monotonic() + 90, valor)
                if len(self.cache) > 64:
                    self.cache.popitem(last=False)
            iniciada.set_result(valor)
            return valor
        except BaseException as exc:
            iniciada.set_exception(exc)
            raise
        finally:
            with self.lock:
                del self.pendientes[clave]

    def portada(self, clave, post):
        with self.lock:
            pagina = self._vigente(clave)
            if pagina:
                return next((v['portada'] for v in pagina['videos'] if v['id'] == post), None)
        return None


def instalar_videos_creadores(app, hub, conexion, scopes_for):
    bp = Blueprint('videos_creadores', __name__)
    ruta = '/api/productos/<producto>/videos-creadores'
    memoria = Paginas()

    def espacio():
        with hub._candado_mutacion:
            creador = hub.boveda.leer().get('open_id')
            scopes = scopes_for(getattr(g, 'firebase_claims', None), creador)
        actual = scopes.get('cache_scope') or scopes.get('owner_scope')
        esperado = request.headers.get('X-Corte-Cache-Scope', '')
        if not actual or not re.fullmatch(r'[a-f0-9]{64}', esperado) or not hmac.compare_digest(actual, esperado):
            raise ErrorDominio('cuenta_cambio_sin_aplicar', 'Actualiza tu cuenta de CUTGC para ver los videos.', 409)
        return actual

    def clave_acceso(scope, producto, numero):
        anunciante, token = conexion.credentials()
        return (scope, anunciante, sha256(token.encode()).digest(), producto, numero), token

    def credencial_o_permiso(exc):
        if exc.codigo in ('conexion_tendencias_pendiente', 'anunciante_pendiente', 'reautorizar_tiktok', 'configuracion_pendiente'):
            return 'conectar_business'
        if exc.codigo == 'sin_permiso_tiktok':
            return 'sin_permiso'
        raise exc

    def parametros(producto):
        numero = request.args.get('pagina', '1')
        if (not PRODUCTO.fullmatch(producto) or set(request.args) - {'pagina'} or len(request.args.getlist('pagina')) > 1
                or not re.fullmatch(r'[1-9][0-9]{0,5}', numero)):
            raise ErrorDominio('parametros_invalidos', 'Revisa el ID de producto y la página solicitada.', 422)
        return int(numero)

    def verificar(clave, producto, numero):
        actual, _ = clave_acceso(espacio(), producto, numero)
        if actual != clave:
            raise ErrorDominio('cuenta_cambio_sin_aplicar', 'La cuenta cambió durante la consulta.', 409)

    @bp.get(ruta)
    def lista(producto):
        if request.method == 'HEAD':
            return '', 405, {'Allow': 'GET'}
        scope, numero = espacio(), parametros(producto)
        try:
            clave, token = clave_acceso(scope, producto, numero)
            pagina = memoria.leer(clave, lambda: _consulta(hub, conexion.client, token, clave[1], producto, numero))
            verificar(clave, producto, numero)
        except ErrorDominio as exc:
            return jsonify(_estado(credencial_o_permiso(exc), numero))
        prefijo = f'/api/productos/{producto}/videos-creadores'
        return jsonify({**pagina, 'videos': [{**v, 'portada': f"{prefijo}/{v['id']}/portada?pagina={numero}"
                                               if v['portada'] else None} for v in pagina['videos']]})

    @bp.get(ruta + '/<post>/portada')
    def portada(producto, post):
        if request.method == 'HEAD':
            return '', 405, {'Allow': 'GET'}
        scope, numero = espacio(), parametros(producto)
        clave, _ = clave_acceso(scope, producto, numero)
        origen = memoria.portada(clave, post) if POST.fullmatch(post) else None
        if not origen:
            raise ErrorDominio('portada_no_disponible', 'Vuelve a consultar los videos para actualizar la portada.', 404)
        imagen = image_response(origen)
        verificar(clave, producto, numero)
        return imagen

    app.register_blueprint(bp)
