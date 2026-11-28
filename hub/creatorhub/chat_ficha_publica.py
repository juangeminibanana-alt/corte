"""Product attributes that TikTok Shop publishes on the exact MX product detail page."""
from __future__ import annotations

from collections import OrderedDict
from copy import deepcopy
import json
import re
import threading
import time

from . import productos_publicos as publica
from .errores import ErrorDominio

# Only anonymous public product data belongs in this shared cache.
_cache: OrderedDict = OrderedDict()
_candado = threading.Lock()
_TTL_OK = 30 * 60
_TTL_ERROR = 120
_MAX_PRODUCTOS = 96


def _filas(valor):
    return [fila for fila in valor if isinstance(fila, dict)] if isinstance(valor, list) else []


def _precio(origen, campos):
    datos = publica._mapa(origen)
    return {destino: texto for origen, destino in campos
            if (texto := publica._texto(datos.get(origen), 80))}


def _lista_acotada(filas, max_filas, max_bytes):
    salida = []
    usado = 0
    for fila in filas[:max_filas]:
        usado += len(json.dumps(fila, ensure_ascii=False, separators=(',', ':')).encode('utf-8')) + 1
        if usado > max_bytes:
            break
        salida.append(fila)
    return salida


def _texto_bloque(bloque):
    if texto := publica._texto(bloque.get('text'), 12000):
        return texto
    rich = publica._mapa(bloque.get('rich_text'))
    plantilla = publica._texto(rich.get('template'), 12000)
    if not plantilla:
        return None
    argumentos = publica._mapa(rich.get('arguments'))
    def reemplazar(coincidencia):
        texto = publica._mapa(publica._mapa(argumentos.get(coincidencia[0])).get('text_attribute')).get('text')
        return publica._texto(texto, 12000) or ''
    return publica._texto(re.sub(r'\{\{[^{}]{1,100}\}\}', reemplazar, plantilla), 12000)


def _normalizar(componente, url, pid, ahora):
    producto = componente['product_info']
    datos = {'producto_id': pid, 'estado': 'disponible', 'fuente': 'TikTok Shop México · ficha pública',
             'url': url, 'consultado_at': ahora}

    if nombre := publica._texto(producto.get('title'), 1000):
        datos['titulo'] = nombre
    if tienda := publica._texto(publica._mapa(producto.get('seller')).get('name'), 300):
        datos['tienda'] = tienda
    categorias = [c for fila in _filas(componente.get('categories')) if (c := publica._texto(fila.get('category_name'), 200))]
    if categorias:
        datos['categorias'] = categorias

    bloques = _filas(producto.get('desc_blocks'))
    parrafos = list(dict.fromkeys(p for b in bloques if (p := _texto_bloque(b))))
    descripcion = '\n'.join(parrafos)
    if descripcion:
        datos['descripcion'] = descripcion

    specs = [{'nombre': n, 'valor': v} for s in _filas(producto.get('specifications'))
             if (n := publica._texto(s.get('name'), 300)) and (v := publica._texto(s.get('value'), 1500))]
    opciones = []
    id_valores = {}
    for grupo in _filas(producto.get('sale_props')):
        nombre = publica._texto(grupo.get('prop_name'), 200)
        if not nombre:
            continue
        valores = []
        for v in _filas(grupo.get('sale_prop_values')):
            valor = publica._texto(v.get('prop_value'), 300)
            if not valor:
                continue
            valores.append(valor)
            if ident := publica._texto(v.get('prop_value_id'), 60):
                id_valores[ident] = (nombre, valor)
        valores = list(dict.fromkeys(valores))
        if valores:
            opciones.append({'nombre': nombre, 'valores': valores})

    variantes = []
    for sku in _filas(producto.get('skus')):
        variante = {}
        if ident := publica._texto(sku.get('sku_id'), 100):
            variante['sku_id'] = ident
        props = {n: v for s in _filas(sku.get('sku_sale_props'))
                 if (n := publica._texto(s.get('prop_name'), 200)) and (v := publica._texto(s.get('prop_value'), 300))}
        if not props and isinstance(sku.get('sale_prop_value_ids'), str):
            props = dict(id_valores[v] for v in sku['sale_prop_value_ids'].split('_') if v in id_valores)
        if props:
            variante['opciones'] = props
        # Numeric status codes are not translated into availability. Zero is a declared stock count.
        if (stock := publica._entero(sku.get('stock'))) is not None:
            variante['stock_declarado'] = stock
        precio = _precio(sku.get('price'), (('sale_price_decimal', 'venta'), ('origin_price_decimal', 'lista'),
                                            ('currency_name', 'moneda')))
        if precio:
            variante['precio'] = precio
        if props or 'sku_id' in variante:
            variantes.append(variante)

    for key, filas in (('especificaciones', specs), ('opciones_venta', opciones), ('variantes_venta', variantes)):
        if filas:
            datos[key] = filas

    precio = _precio(producto.get('price'), (('real_price', 'venta_publicada'), ('original_price', 'lista_publicada'),
                     ('min_sku_price', 'minimo'), ('max_sku_price', 'maximo'), ('currency', 'moneda')))
    if precio:
        datos['precio'] = precio
    calificacion = publica._mapa(producto.get('review'))
    reputacion = {}
    if (promedio := publica._promedio(calificacion.get('product_rating'))) is not None:
        reputacion['promedio'] = promedio
    if (total := publica._entero(calificacion.get('review_count'))) is not None:
        reputacion['cantidad'] = total
    if reputacion:
        datos['valoracion_producto'] = reputacion
    guia = publica._mapa(producto.get('size_guide'))
    if guia and publica._imagenes(publica._mapa(guia.get('image')).get('url_list'), 1):
        datos['guia_tallas'] = {'formato': 'imagen', 'titulo': publica._texto(guia.get('title'), 160)}
    fotos = len(_filas(producto.get('images')))
    ilustraciones = sum(bool(b.get('image')) for b in bloques)
    if fotos or ilustraciones:
        datos['galeria'] = {'cantidad_imagenes': fotos, 'imagenes_en_descripcion': ilustraciones}
    if not any(k in datos for k in ('descripcion', 'especificaciones', 'opciones_venta', 'variantes_venta',
                                    'guia_tallas', 'precio', 'valoracion_producto')):
        datos['estado'] = 'sin_datos'
    return datos


def _fotos_vendedor(producto: dict) -> list[dict]:
    """Una foto por recurso, sin confundir las URL alternativas del mismo CDN con fotos distintas."""
    fotos = []
    vistos = set()

    def agregar(imagen, etiqueta, tipo):
        urls = publica._imagenes(publica._mapa(imagen).get('url_list'), 1)
        if urls and (tipo, etiqueta, urls[0]) not in vistos:
            vistos.add((tipo, etiqueta, urls[0]))
            fotos.append({'tipo': tipo, 'etiqueta': etiqueta, 'url': urls[0]})

    guia = publica._mapa(producto.get('size_guide'))
    agregar(guia.get('image'), 'Guía de tallas del vendedor', 'guia')
    for imagen in _filas(producto.get('images')):
        agregar(imagen, 'Foto del producto', 'galeria')
    for grupo in _filas(producto.get('sale_props')):
        for valor in _filas(grupo.get('sale_prop_values')):
            etiqueta = publica._texto(valor.get('prop_value'), 300)
            if etiqueta:
                agregar(valor.get('image'), etiqueta, 'variante')
    for bloque in _filas(producto.get('desc_blocks')):
        agregar(bloque.get('image'), 'Detalle del vendedor', 'descripcion')
    return fotos


def _para_destino(ficha: dict, con_fotos: bool) -> dict:
    """El catálogo conserva las variantes completas. El chat tiene un presupuesto por sección."""
    if con_fotos:
        return deepcopy(ficha)
    salida = {k: deepcopy(v) for k, v in ficha.items() if k != 'fotos'}
    parciales = {}
    if 'categorias' in salida:
        salida['categorias'] = salida['categorias'][:20]
    texto = salida.get('descripcion', '')
    if len(texto) > 12000:
        salida['descripcion'] = texto[:12000]
        parciales['descripcion_caracteres'] = {'total': len(texto), 'incluidos': 12000}
    for grupo in salida.get('opciones_venta', []):
        valores = grupo['valores']
        grupo['valores'] = _lista_acotada(valores, 300, 9500)
        if len(grupo['valores']) < len(valores):
            grupo['total_valores'] = len(valores)
    for key, tope, nbytes in (('especificaciones', 130, 14000), ('opciones_venta', 45, 18000), ('variantes_venta', 300, 52000)):
        if key in salida:
            filas = salida[key]
            salida[key] = _lista_acotada(filas, tope, nbytes)
            if len(salida[key]) < len(filas):
                parciales[key] = {'total': len(filas), 'incluidos': len(salida[key])}
    if parciales:
        salida['secciones_parciales'] = parciales
    return salida


def consultar(producto_id: str, *, con_fotos: bool = False) -> dict:
    """Return a dated public listing, or a typed failure. No credentials or caller-provided URL."""
    pid = publica._pid(producto_id)
    with _candado:
        anterior = _cache.get(pid)
        if anterior is not None and anterior[0] > time.monotonic():
            _cache.move_to_end(pid)
            return _para_destino(anterior[1], con_fotos)
    url = f'https://shop.tiktok.com/mx/pdp/{pid}'
    ahora = int(time.time())
    try:
        cuerpo, final = publica._descargar(url, pid)
        componente, canonica = publica.componente_producto(cuerpo, pid, final)
        datos = _normalizar(componente, canonica, pid, ahora)
        datos['fotos'] = _fotos_vendedor(componente['product_info'])
        if datos['fotos']:
            datos['estado'] = 'disponible'
    except ErrorDominio as exc:
        estado = {'fuente_verificacion_requerida': 'verificacion_requerida',
                  'fuente_sin_datos': 'sin_datos'}.get(exc.codigo, 'no_disponible')
        datos = {'producto_id': pid, 'estado': estado, 'fuente': 'TikTok Shop México · ficha pública',
                 'url': url, 'consultado_at': ahora}
    duracion = _TTL_OK if datos['estado'] == 'disponible' else _TTL_ERROR
    with _candado:
        anterior = _cache.get(pid)
        if anterior and anterior[1]['estado'] == 'disponible' and datos['estado'] in ('no_disponible', 'verificacion_requerida'):
            datos = dict(anterior[1], actualizacion=datos['estado'])
        peso = len(json.dumps(datos, ensure_ascii=False).encode('utf8'))
        _cache[pid] = (time.monotonic() + duracion, datos, peso)
        _cache.move_to_end(pid)
        while len(_cache) > _MAX_PRODUCTOS or sum(v[2] for v in _cache.values()) > 8 * 1024 * 1024:
            _cache.popitem(last=False)
    return _para_destino(datos, con_fotos)
