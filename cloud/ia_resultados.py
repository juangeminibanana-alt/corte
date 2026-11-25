"""Vincula la prenda al envío real y mide exclusivamente pedidos atribuidos a ese video."""
import json

from cloud.ia_planes import huella, identificador, invalido, producto, serializar
from creatorhub.errores import ErrorDominio


def _huella_ficha(datos):
    return huella(serializar({k: datos[k] for k in ('titulo', 'titulo_ancla', 'product_id', 'is_ai_generated') if k in datos}))


def vincular_envio(store, hub, scope, creador, solicitud):
    datos = dict(solicitud)
    plan_id = identificador(datos.pop('plan_ia_id'))
    prenda = producto(datos.get('product_id'))
    if datos.get('confirmar') is not True:
        raise invalido('Confirma la publicación desde su pantalla de revisión.')
    payload = hub.publicaciones_shop.preparar({k: v for k, v in datos.items()
                                               if k not in ('confirmar', 'programada_at')})['payload']
    archivo = huella(payload['video_info']['file_id'])
    firma = huella(serializar(payload))
    ficha = _huella_ficha({**datos, 'titulo_ancla': payload['product_link_info']['title']})
    cuenta = huella(creador)
    with store.conexion(True) as db:
        plan = store.uno(db, scope, plan_id)
        if plan['estado'] != 'aprobado' or not any(p['producto_id'] == prenda for p in plan['propuestas']):
            raise ErrorDominio('conflicto', 'La prenda debe formar parte de un plan aprobado.', 409)
        otro = db.execute('SELECT plan,producto FROM enlaces WHERE scope=? AND archivo=?', (scope, archivo)).fetchone()
        if otro and (otro['plan'], otro['producto']) != (plan_id, prenda):
            raise ErrorDominio('conflicto', 'El archivo ya se eligió para otra prenda o plan.', 409)
        previo = db.execute('SELECT archivo,solicitud FROM enlaces WHERE scope=? AND plan=? AND producto=?',
                            (scope, plan_id, prenda)).fetchone()
        if previo:
            if (archivo, firma) == (previo['archivo'], previo['solicitud']):
                return datos
            with hub.almacen.lector() as datos_hub:
                envio = datos_hub.execute('SELECT 1 FROM publicaciones_shop WHERE cuenta_sha256=? AND archivo_sha256=?',
                                         (cuenta, previo['archivo'])).fetchone()
                agenda = datos_hub.execute('SELECT estado FROM agenda_publicaciones_shop WHERE cuenta_sha256=? '
                                           'AND archivo_sha256=? ORDER BY consentida_at DESC,rowid DESC LIMIT 1',
                                           (cuenta, previo['archivo'])).fetchone()
            if envio or (agenda and agenda['estado'] not in ('cancelada', 'fallida')):
                raise ErrorDominio('conflicto', 'Este plan ya tiene un video enviado o programado para esa prenda.', 409)
            db.execute('DELETE FROM enlaces WHERE scope=? AND plan=? AND producto=?', (scope, plan_id, prenda))
        with hub.almacen.lector() as datos_hub:
            anterior = datos_hub.execute("""SELECT 1 FROM publicaciones_shop WHERE cuenta_sha256=? AND archivo_sha256=?
                UNION ALL SELECT 1 FROM agenda_publicaciones_shop WHERE cuenta_sha256=? AND archivo_sha256=?
                AND estado NOT IN ('cancelada','fallida') LIMIT 1""", (cuenta, archivo, cuenta, archivo)).fetchone()
        if anterior:
            raise ErrorDominio('conflicto', 'Ese archivo ya se programó o publicó antes de vincularlo con este plan.', 409)
        db.execute('INSERT INTO enlaces(scope,plan,producto,archivo,solicitud,ficha) VALUES(?,?,?,?,?,?)',
                   (scope, plan_id, prenda, archivo, firma, ficha))
    return datos


def _atribucion(datos, cuenta, enlace, prenda):
    claves = (cuenta, enlace['archivo'])
    agenda = datos.execute('SELECT estado,video_id,datos_json FROM agenda_publicaciones_shop '
                           'WHERE cuenta_sha256=? AND archivo_sha256=? ORDER BY consentida_at DESC,rowid DESC LIMIT 1',
                           claves).fetchone()
    registro = datos.execute('SELECT solicitud_sha256,resultado_json FROM publicaciones_shop '
                            'WHERE cuenta_sha256=? AND archivo_sha256=?', claves).fetchone()
    if registro and registro['solicitud_sha256'] == enlace['solicitud']:
        if not registro['resultado_json']:
            return 'en_revision', None
        return 'en_revision', json.loads(registro['resultado_json']).get('video_id')
    if agenda and _huella_ficha(json.loads(agenda['datos_json'])) == enlace['ficha']:
        return {'programada': 'programada', 'enviando': 'en_revision', 'aceptada': 'en_revision',
                'por_verificar': 'en_revision', 'fallida': 'fallida', 'cancelada': 'cancelada'}[agenda['estado']], agenda['video_id']
    return 'sin_publicar', None


def _comisiones(datos, vid, prenda, desde, fin):
    filas = datos.execute("""SELECT o.order_id,o.estado,o.huella,l.moneda,l.com_estimada_centavos,l.com_real_centavos
        FROM orden_lineas l JOIN ordenes o USING(order_id)
        WHERE l.tipo_contenido='VIDEO' AND l.content_id=? AND l.product_id=? AND o.creada_at>=? AND o.creada_at<?
          AND o.estado IN ('To-SETTLE','SETTLED') AND l.cantidad>MAX(l.reembolsadas,l.devueltas)
          AND NOT EXISTS (SELECT 1 FROM muestras m WHERE m.main_order_id=o.order_id)""", (vid, prenda, desde, fin)).fetchall()
    def importe(lineas, clave):
        if any(f['moneda'] != 'MXN' or f[clave] is None or f['huella'] == 'incompleta' for f in lineas):
            return None
        return sum(f[clave] for f in lineas)
    return {'pedidos': len({f['order_id'] for f in filas}),
            'comision_estimada_centavos': importe(filas, 'com_estimada_centavos'),
            'comision_liquidada_centavos': importe([f for f in filas if f['estado'] == 'SETTLED'], 'com_real_centavos')}


def resultados(store, hub, scope, creador, plan_id, dias):
    with store.conexion() as db:
        plan = store.uno(db, scope, plan_id)
        enlaces = {r['producto']: r for r in db.execute('SELECT * FROM enlaces WHERE scope=? AND plan=?', (scope, plan_id))}
    cuenta, ahora = huella(creador), int(store.ahora())
    items = []
    for p in plan['propuestas']:
        prenda = p['producto_id']
        item = {'producto_id': prenda, 'estado': 'sin_publicar', 'video_id': None, 'desde_at': None, 'hasta_at': None,
                'pedidos': None, 'comision_estimada_centavos': None, 'comision_liquidada_centavos': None}
        items.append(item)
        enlace = enlaces.get(prenda)
        if not enlace:
            continue
        with hub.almacen.lector() as datos:
            estado, vid = _atribucion(datos, cuenta, enlace, prenda)
            item.update(estado=estado, video_id=vid)
            if not vid:
                continue
            catalogo = datos.execute('SELECT creado_at FROM videos_tiktok WHERE video_id=?', (vid,)).fetchone()
        # Un envío aceptado aún puede fallar en moderación. El catálogo o la respuesta oficial
        # de estado son las únicas pruebas que fijan el inicio de la ventana de atribución.
        desde = (catalogo and catalogo['creado_at']) or enlace['publicado_at']
        if not desde and enlace['estado_video'] == 'fallida':
            item['estado'] = 'fallida'
            continue
        if not desde and (enlace['comprobado_at'] or 0) < ahora - 300:
            try:
                ver = hub.publicaciones_shop.estado(vid)
            except ErrorDominio:
                ver = {}
            desde = ver.get('publicado_en') if ver.get('estado') == 'publicada' else None
            if type(desde) is not int or not 0 < desde <= ahora:
                desde = None
            with store.conexion(True) as db:
                db.execute('UPDATE enlaces SET comprobado_at=?,publicado_at=?,estado_video=? WHERE scope=? AND '
                           'plan=? AND producto=? AND archivo=?', (ahora, desde, ver.get('estado'), scope, plan_id, prenda, enlace['archivo']))
            if ver.get('estado') == 'fallida':
                item['estado'] = 'fallida'
        if not desde:
            continue
        fin = desde + dias * 86400
        item.update(estado='en_curso', desde_at=desde, hasta_at=fin)
        with hub.almacen.lector() as datos:
            sync = datos.execute("SELECT MAX(terminado_at) FROM sync_pasos WHERE paso='ordenes' AND estado='ok'").fetchone()[0]
            if sync is None or sync < desde:
                continue
            item.update(_comisiones(datos, vid, prenda, desde, min(fin, ahora + 1)))
            if min(sync, ahora) >= fin:
                item['estado'] = 'completo'
    return {'dias': dias, 'items': items}
