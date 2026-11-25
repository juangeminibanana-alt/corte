"""Plan de grabación a partir de pedidos pagados y muestras de esta cuenta."""
from __future__ import annotations

from contextlib import nullcontext
import datetime as dt
import re

from . import comun
from .analitica.imagenes import ResolutorImagenes
from .analitica.reglas import nombre_corto
from .errores import ErrorDominio
from .guiones_vertex import completar_guiones


DIAS = 30
_PRODUCTO = re.compile(r'[0-9]{1,25}')

# Las comisiones de una línea ya incorporan la cantidad. Una moneda ausente, la huella
# incompleta o un monto faltante se conservan como desconocidos, igual que en Inicio.
_VENTAS = """
WITH pagadas AS (
    SELECT o.order_id, o.estado, o.huella, l.product_id, l.producto_nombre, l.moneda,
           l.com_real_centavos, l.com_estimada_centavos, l.content_id, l.tipo_contenido,
           MAX(0, l.cantidad - MAX(l.reembolsadas, l.devueltas)) AS netas
    FROM ordenes o JOIN orden_lineas l USING(order_id)
    WHERE o.creada_at BETWEEN ? AND ? AND o.estado IN ('SETTLED','To-SETTLE')
      AND NOT EXISTS (SELECT 1 FROM muestras m WHERE m.main_order_id=o.order_id)
)
SELECT product_id, MAX(producto_nombre) AS titulo, COUNT(DISTINCT order_id) AS pedidos,
       SUM(netas) AS unidades,
       CASE WHEN MIN(CASE WHEN moneda='MXN' AND huella<>'incompleta' AND com_estimada_centavos IS NOT NULL
                          THEN 1 ELSE 0 END)=1 THEN SUM(com_estimada_centavos) END AS comision_estimada_centavos,
       CASE WHEN MIN(CASE WHEN estado<>'SETTLED' OR
                         (moneda='MXN' AND huella<>'incompleta' AND com_real_centavos IS NOT NULL)
                         THEN 1 ELSE 0 END)=1
            THEN SUM(CASE WHEN estado='SETTLED' THEN com_real_centavos ELSE 0 END) END AS comision_liquidada_centavos,
       COUNT(DISTINCT CASE WHEN tipo_contenido='VIDEO' THEN content_id END) AS videos
FROM pagadas WHERE netas>0 GROUP BY product_id
"""

_MUESTRAS = """
SELECT product_id, MAX(titulo) AS titulo, MIN(fecha_limite_at) AS fecha_limite_at
FROM v_muestras WHERE recibida AND pendiente AND promocionable AND grupo<>'pausada'
  AND etapa NOT IN ('video_listo','programada','publicada')
GROUP BY product_id
"""


def _catalogo(db, ahora, producto_id, excluidos):
    inicio = comun.ts_local(ahora).date() - dt.timedelta(days=DIAS - 1)
    ventas = {r['product_id']: dict(r) for r in db.execute(_VENTAS, (comun.epoch_de_fecha_local(inicio.isoformat(), 0), ahora))}
    muestras = {r['product_id']: r for r in db.execute(_MUESTRAS)}
    fichas = {r['product_id']: r for r in db.execute('SELECT product_id,titulo,con_inventario FROM productos')}
    ids = ventas.keys() | muestras.keys()
    if producto_id and producto_id in fichas:
        ids.add(producto_id)
    imagenes = ResolutorImagenes(db)
    catalogo = {}
    for pid in ids - excluidos:
        if not _PRODUCTO.fullmatch(pid):
            continue
        ficha = fichas.get(pid)
        if ficha is not None and ficha['con_inventario'] == 0:
            continue
        venta, muestra = ventas.get(pid), muestras.get(pid)
        titulo = ((ficha['titulo'] if ficha else None) or (muestra['titulo'] if muestra else None)
                  or (venta['titulo'] if venta else None))
        if not titulo:
            continue
        evidencia = {k: venta[k] if venta else 0 for k in
                     ('pedidos', 'unidades', 'videos', 'comision_estimada_centavos', 'comision_liquidada_centavos')}
        evidencia['fecha_limite_at'] = muestra['fecha_limite_at'] if muestra else None
        catalogo[pid] = {'producto_id': pid, 'nombre': nombre_corto(titulo) or titulo[:95],
                         'imagen': imagenes.producto(pid), 'muestra': muestra is not None, 'evidencia': evidencia}
    return catalogo


def _seleccionar(catalogo, objetivo, producto_id, ahora):
    def orden_ventas(p):
        e = p['evidencia']
        return (-(e['comision_estimada_centavos'] or 0), -(e['comision_liquidada_centavos'] or 0),
                -e['pedidos'], e['videos'], p['producto_id'])

    def orden_muestra(p):
        limite = p['evidencia']['fecha_limite_at']
        return (limite is None, limite < ahora if limite else False,
                abs(limite - ahora) if limite else 0, *orden_ventas(p))

    ventas = sorted((p for p in catalogo.values() if p['evidencia']['pedidos']), key=orden_ventas)
    muestras = sorted((p for p in catalogo.values() if p['muestra']), key=orden_muestra)
    seleccion = {}

    def incorporar(p, tipo):
        if p['producto_id'] not in seleccion:
            seleccion[p['producto_id']] = (p, tipo)

    if producto_id:
        p = catalogo.get(producto_id)
        if p is None:
            raise ErrorDominio('no_encontrado', 'Esta prenda no está disponible para preparar un video.', 404)
        incorporar(p, 'muestra' if p['muestra'] and (not p['evidencia']['pedidos'] or objetivo == 'muestras') else 'venta')
    if objetivo == 'equilibrado' and ventas and muestras:
        # Protege un lugar para el plazo más cercano y otro para una prenda distinta con demanda.
        incorporar(muestras[0], 'muestra')
        siguiente = next((p for p in ventas if p['producto_id'] not in seleccion), None)
        if siguiente:
            incorporar(siguiente, 'venta')
    grupos = ((muestras, 'muestra'), (ventas, 'venta')) if objetivo == 'muestras' else ((ventas, 'venta'), (muestras, 'muestra'))
    for lista, tipo in grupos:
        for p in lista:
            incorporar(p, tipo)
    return list(seleccion.values())


def _motivo(e, tipo, ahora):
    if tipo == 'muestra':
        if e['fecha_limite_at']:
            fecha = comun.ts_local(e['fecha_limite_at']).strftime('%d/%m')
            if e['fecha_limite_at'] < ahora:
                return f'La muestra sigue pendiente y su fecha límite fue el {fecha}. Revisa el compromiso en Prendas.'
            return f'Tienes la muestra en mano y su fecha límite es el {fecha}. Reserva una toma para ella.'
        return 'Recibiste esta muestra y sigue pendiente de contenido. Puedes preparar su demostración.'
    if not e['pedidos']:
        return 'Elegiste este producto del catálogo. En los últimos 30 días no registra pedidos pagados.'
    pedidos = f"{e['pedidos']} pedido" + (' pagado' if e['pedidos'] == 1 else 's pagados')
    motivo = f'Esta prenda suma {pedidos} en los últimos 30 días'
    if e['comision_estimada_centavos'] is not None:
        motivo += f" y ${e['comision_estimada_centavos'] / 100:,.2f} MXN de comisión estimada"
    return motivo + '.'


def _guion_base(nombre, minutos):
    texto = nombre.casefold()
    if any(p in texto for p in ('botín', 'botin', 'bota', 'tenis', 'zapato', 'sandalia')):
        detalle, prueba, gancho = 'la suela y el perfil', 'cómo se ve al caminar', '¿Cómo se ve este par puesto y en movimiento?'
    elif any(p in texto for p in ('gorra', 'sombrero', 'gorro')):
        detalle, prueba, gancho = 'la forma y el acabado', 'la silueta de frente y de perfil', 'Así cambia el perfil cuando te lo pones.'
    elif any(p in texto for p in ('chaqueta', 'chamarra', 'camisa', 'pantalón', 'vestido', 'camiseta', 'sudadera')):
        detalle, prueba, gancho = 'la tela y las costuras', 'cómo cae al moverte', 'En la foto se ve de una forma. Mira cómo queda en movimiento.'
    else:
        detalle, prueba, gancho = 'un detalle del acabado', 'su uso en una situación real', 'Te enseño el detalle que cuesta apreciar en una foto.'
    tomas = [f'Abre con {nombre} en plano completo.', f'Muestra {detalle} de cerca.', f'Graba {prueba}.']
    if minutos >= 30:
        tomas.append('Repite el plano inicial desde otro ángulo para tener dos opciones de edición.')
    return {'gancho': gancho, 'tomas': tomas,
            'texto': f'Hoy te enseño {nombre}. Mira {detalle} en primer plano. Ahora fíjate en {prueba}. '
                     'Te dejo la ficha del producto para que revises los detalles.',
            'descripcion': f'{nombre} en detalle. Encuentra la ficha en el producto enlazado.'}


def generar_plan(hub, minutos, objetivo, cantidad=3, excluir=None, producto_id=None, permitir_modelo=True, enfoque='',
                 *, lectura_cuenta=nullcontext):
    if type(minutos) is not int or not 15 <= minutos <= 240 or type(cantidad) is not int or not 1 <= cantidad <= 3:
        raise ErrorDominio('validacion', 'Elige de 15 a 240 minutos y de una a tres prendas.')
    if objetivo not in ('equilibrado', 'ventas', 'muestras'):
        raise ErrorDominio('validacion', 'Elige un objetivo de grabación válido.')
    if not isinstance(enfoque, str) or len(enfoque) > 280:
        raise ErrorDominio('validacion', 'Resume la indicación para el guion en 280 caracteres.')
    if producto_id is not None and (not isinstance(producto_id, str) or not _PRODUCTO.fullmatch(producto_id)):
        raise ErrorDominio('validacion', 'Selecciona un producto válido.')
    if excluir is not None and (not isinstance(excluir, list) or len(excluir) > 50
                               or any(not isinstance(p, str) or not _PRODUCTO.fullmatch(p) for p in excluir)):
        raise ErrorDominio('validacion', 'La lista de prendas omitidas no es válida.')
    ahora = int(hub.reloj.ahora())
    with lectura_cuenta(), hub.almacen.lector() as db:
        catalogo = _catalogo(db, ahora, producto_id, set(excluir or ()))
    ordenadas = _seleccionar(catalogo, objetivo, producto_id, ahora)
    por_prenda = minutos // max(1, min(cantidad, len(ordenadas)))
    fichas = []
    for producto, tipo in ordenadas[:cantidad + 3]:
        evidencia = producto['evidencia']
        fichas.append({'producto_id': producto['producto_id'], 'nombre': producto['nombre'],
                       'imagen': producto['imagen'], 'motivo': _motivo(evidencia, tipo, ahora),
                       'tipo': tipo, 'evidencia': evidencia, 'guion': _guion_base(producto['nombre'], por_prenda),
                       'grabada': False})
    # Ninguna llamada de red mantiene abierto el lector de la cuenta.
    guiones = completar_guiones(fichas, por_prenda, enfoque.strip()) if fichas and permitir_modelo else None
    if guiones:
        for ficha, guion in zip(fichas, guiones, strict=True):
            ficha['guion'] = guion
    return {'minutos': minutos, 'objetivo': objetivo, 'periodo_dias': DIAS, 'disponibles': len(ordenadas),
            'propuestas': fichas[:cantidad], 'alternativas': fichas[cantidad:], 'motor': 'gemini' if guiones else 'reglas'}
