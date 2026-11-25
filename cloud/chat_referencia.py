"""Ficha y fotografía de la prenda elegida explícitamente para un turno."""
from __future__ import annotations

import base64
from io import BytesIO
import json
import os
import re

from PIL import Image, ImageOps
from creatorhub.analitica.vista import Vista
from creatorhub.productos_evidencia import leer_evidencia


def _filas_acotadas(filas, caracteres):
    """Conserva filas enteras. Cada sección informa su total si no cabe completa."""
    seleccion = []
    for fila in filas:
        largo = len(json.dumps(fila, ensure_ascii=False, separators=(',', ':')))
        if largo > caracteres:
            break
        seleccion.append(fila)
        caracteres -= largo
    return seleccion


def _variantes_muestra(muestra):
    opciones = {}
    variantes = []
    for sku in muestra['skus']:
        propiedades = sku['propiedades']
        for propiedad in propiedades:
            nombre, valor = propiedad['nombre'], propiedad['valor']
            if nombre and valor:
                opciones.setdefault(nombre, {})[valor] = None
        variantes.append({'sku_id': sku['sku_id'], 'propiedades': propiedades,
                          'precio_centavos': sku['precio_centavos'], 'solicitable_como_muestra': sku['disponible'],
                          'motivo': sku['motivo_texto']})
    return {'estado_solicitud': muestra['estado_texto'], 'consultado_at': muestra['consultado_at'],
            'opciones': [{'nombre': nombre, 'valores': list(valores)} for nombre, valores in opciones.items()],
            'total_skus': len(variantes), 'skus': _filas_acotadas(variantes, 30000)}


def _evidencia(vista, pid, referencia):
    evidencia = leer_evidencia(vista.conn, vista.img, pid)
    guia = evidencia['tabla_tallas']
    if guia:
        tabla = guia.get('tabla') or {}
        filas = tabla.get('filas') or []
        referencia['tabla_tallas'] = {
            'estado': guia['estado'], 'fuente': (guia.get('fuente') or {}).get('nombre'), 'consultado_at': guia.get('consultado_at'),
            'columnas': tabla.get('columnas', []), 'unidad': tabla.get('unidad'),
            'total_filas': len(filas), 'filas': _filas_acotadas(filas, 16000),
            'cantidad_imagenes': len(tabla.get('imagenes', []))}
        # Son rutas autenticadas producidas por leer_evidencia. Se consumen antes de entregar la ficha.
        referencia['_imagenes_tabla'] = tabla.get('imagenes', [])
    resenas = evidencia['resenas']
    if resenas:
        seleccion = [{'texto': r['texto'][:900], 'estrellas': r['estrellas'], 'variante': r['variante'],
                      'compra_verificada': r['compra_verificada']} for r in resenas['items'][:8]]
        referencia['resenas'] = {'estado': resenas['estado'], 'promedio': resenas['promedio'],
                                 'total_reportado': resenas['total'], 'vista_previa': seleccion,
                                 'consultado_at': resenas.get('consultado_at')}


def ficha(db, producto_id, ahora):
    fila = db.execute("""
        SELECT p.titulo AS catalogo, p.categoria, v.titulo AS vitrina,
               p.moneda, p.precio_min_centavos, p.precio_max_centavos,
               p.con_inventario, p.comision_bp, p.unidades_vendidas, p.consultado_at,
               COALESCE(t.nombre,v.tienda_nombre) AS tienda,
               (SELECT l.producto_nombre FROM orden_lineas l JOIN ordenes o USING(order_id)
                WHERE l.product_id=i.id AND l.producto_nombre<>'' ORDER BY o.creada_at DESC, l.order_id, l.linea_n
                LIMIT 1) AS pedido,
               (SELECT variante FROM v_muestras WHERE product_id=i.id AND recibida AND variante<>''
                ORDER BY solicitada_at_efectiva DESC, application_id LIMIT 1) AS variante,
               (p.product_id IS NOT NULL OR v.product_id IS NOT NULL OR
                EXISTS(SELECT 1 FROM muestras WHERE product_id=i.id) OR
                EXISTS(SELECT 1 FROM orden_lineas WHERE product_id=i.id) OR
                EXISTS(SELECT 1 FROM solicitudes_recuperadas WHERE product_id=i.id AND estado='ok')) AS disponible
        FROM (SELECT ? AS id) i LEFT JOIN productos p ON p.product_id=i.id
                               LEFT JOIN tiendas t ON t.tienda_key=p.tienda_key
                               LEFT JOIN vitrina v ON v.product_id=i.id""", (producto_id,)).fetchone()
    referencia = {'producto_id': producto_id, 'nombre': fila['catalogo'] or fila['vitrina'] or fila['pedido'], 'foto': None}
    if not fila['disponible']:
        return referencia, False
    vista = Vista(db, ahora)
    if fila['categoria']:
        referencia['categoria'] = fila['categoria']
    if fila['tienda']:
        referencia['tienda'] = fila['tienda']
    if fila['variante']:
        referencia['variante_muestra'] = fila['variante']
    if fila['catalogo']:
        referencia['catalogo'] = {k: fila[k] for k in ('moneda', 'precio_min_centavos', 'precio_max_centavos',
                                                      'comision_bp', 'unidades_vendidas', 'consultado_at')}
        inventario = fila['con_inventario']
        referencia['catalogo']['con_inventario'] = bool(inventario) if inventario is not None else None
    vitrina = vista.vitrina_extendida(producto_id)
    if vitrina:
        referencia['vitrina'] = vitrina
    muestra = vista.elegibilidad_muestra(producto_id)
    if muestra:
        referencia['variantes_muestra'] = _variantes_muestra(muestra)
    referencia['fotos_en_galeria'] = len(vista.galeria_vitrina(producto_id))
    _evidencia(vista, producto_id, referencia)
    return referencia, True


def foto_jpeg(ruta):
    """Un raster con orientación correcta, sin metadatos ni dependencia de una URL externa."""
    try:
        with open(ruta, 'rb') as archivo:
            if os.fstat(archivo.fileno()).st_size > 12 * 1024 * 1024:
                return None
            with Image.open(archivo, formats=('JPEG', 'PNG', 'WEBP', 'GIF')) as original:
                if original.width * original.height > 16_000_000:
                    return None
                imagen = ImageOps.exif_transpose(original)
                imagen.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
                rgba = imagen.convert('RGBA')
                fondo = Image.new('RGB', rgba.size, 'white')
                fondo.paste(rgba, mask=rgba.getchannel('A'))
                with BytesIO() as salida:
                    fondo.save(salida, 'JPEG', quality=85)
                    if salida.tell() <= 2 * 1024 * 1024:
                        return {'mime': 'image/jpeg', 'base64': base64.b64encode(salida.getvalue()).decode('ascii')}
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        pass
    return None


def _primera_foto(imagenes, claves):
    for tipo, clave in claves:
        resultado = imagenes.servir(tipo, clave, None, None)
        if resultado.status == 200 and resultado.archivo:
            foto = foto_jpeg(resultado.archivo)
            if foto is None:
                reducida = imagenes.servir(tipo, clave, None, 'md')
                if reducida.status == 200 and reducida.archivo:
                    foto = foto_jpeg(reducida.archivo)
            if foto:
                return foto
    return None


def completar(imagenes, contexto, *, en_dispositivo):
    referencia = contexto.get('referencia_prenda')
    if not referencia or contexto.get('prenda_elegida_disponible') is False:
        return
    pid = referencia['producto_id']
    if en_dispositivo:
        referencia['publicacion_vendedor'] = {'estado': 'pendiente_dispositivo'}
    else:
        from creatorhub import chat_ficha_publica
        referencia['publicacion_vendedor'] = chat_ficha_publica.consultar(pid)
    # servir() sólo resuelve claves registradas en la caché de imágenes del estudio.
    referencia['foto'] = _primera_foto(imagenes, [('p', pid), ('g', f'{pid}-0')])
    claves = []
    for ruta in referencia.pop('_imagenes_tabla', []):
        valida = re.fullmatch(r'/img/e/(' + re.escape(pid) + r'-[0-9a-f]{16})\?v=(?:0|[0-9a-f]{8})', ruta)
        if valida:
            claves.append(('e', valida[1]))
    if claves:
        referencia['foto_tabla_tallas'] = _primera_foto(imagenes, claves)
