"""Entrada de despliegue para activar una vez la agenda en el espacio original de Google."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import threading
import time


def _emitir(etapa, datos):
    # El operador sólo necesita cifras agregadas. Nunca incluye la cuenta ni las respuestas de TikTok.
    print('CUTGC_VITRINA_273 ' + json.dumps({'etapa': etapa, **datos}, ensure_ascii=True), flush=True)


def _guardar(ruta, datos):
    temporal = ruta.with_suffix('.tmp')
    with temporal.open('w', encoding='utf8') as f:
        json.dump(datos, f)
        f.flush()
        os.fsync(f.fileno())
    temporal.replace(ruta)


def _cobertura(hub):
    with hub.almacen.lector() as db:
        fila = db.execute("""SELECT COUNT(*) AS articulos,
            COUNT(CASE WHEN EXISTS(SELECT 1 FROM plan_videos p LEFT JOIN muestras m USING(application_id)
              WHERE p.eliminado=0 AND COALESCE(p.product_id,m.product_id)=v.product_id) THEN 1 END) AS con_plan,
            COUNT(CASE WHEN NULLIF(v.imagen_url,'') IS NOT NULL THEN 1 END) AS con_portada,
            COUNT(CASE WHEN json_array_length(v.galeria_json)>1 THEN 1 END) AS con_varias_fotos,
            COUNT(CASE WHEN EXISTS(SELECT 1 FROM muestra_etiquetas e WHERE e.product_id=v.product_id
              AND json_array_length(e.skus_json)>0) THEN 1 END) AS con_sku_de_muestra
            FROM vitrina v""").fetchone()
        fechas = db.execute("""SELECT COUNT(DISTINCT v.product_id) AS con_fecha,
            MIN(p.fecha_plan) AS primera_fecha, MAX(p.fecha_plan) AS ultima_fecha
            FROM plan_videos p LEFT JOIN muestras m USING(application_id)
            JOIN vitrina v ON v.product_id=COALESCE(p.product_id,m.product_id)
            WHERE p.eliminado=0 AND p.fecha_plan IS NOT NULL""").fetchone()
        return {**dict(fila), **dict(fechas)}


def _comprobar_ficha(hub):
    with hub.almacen.lector() as db:
        producto = db.execute("""SELECT v.product_id FROM vitrina v
            WHERE NOT EXISTS (SELECT 1 FROM muestras m WHERE m.product_id=v.product_id)
            ORDER BY v.product_id LIMIT 1""").fetchone()
    if producto is not None:
        ficha = hub.evidencia.vendedor(producto[0])
        _emitir('ficha_sin_muestra', {'estado': ficha.get('estado'), 'mismo_producto': ficha.get('producto_id') == producto[0],
                'fotos': len(ficha.get('fotos', [])), 'variantes': len(ficha.get('variantes_venta', [])),
                'guia_tallas': bool(ficha.get('guia_tallas'))})


def activar(hub, directorio):
    recibo = directorio / 'agenda-vitrina-273.json'
    registro = json.loads(recibo.read_text('utf8')) if recibo.exists() else {}
    if registro.get('terminada'):
        _emitir('ya_activada', registro['resultado'])
        return
    # El factory entrega el hub original; ningún subespacio de otro creador entra aquí.
    cuenta = hub.auth.cuenta() or {}
    nombre = (cuenta.get('username') or '').strip().casefold()
    if not nombre:
        _emitir('sin_cuenta_de_shop', {})
        return
    firma = hashlib.sha256(nombre.encode('utf8')).hexdigest()
    if registro and registro.get('cuenta') != firma:
        _emitir('cambio_de_cuenta', {})
        return
    if not registro:
        registro = {'cuenta': firma}
        _guardar(recibo, registro)
    if 'resultado' not in registro:
        for intento in range(3):
            actual = (hub.auth.cuenta() or {}).get('username') or ''
            if actual.strip().casefold() != nombre:
                _emitir('cambio_de_cuenta', {})
                return
            try:
                resultado = hub.showcase.planificar_vitrina()
            except Exception as exc:
                _emitir('error_plan', {'tipo': type(exc).__name__, 'codigo': str(getattr(exc, 'codigo', ''))[:80]})
                if intento == 2: return
                time.sleep(15 * (intento + 1))
                continue
            registro['resultado'] = {k: resultado[k] for k in
                ('activa', 'total', 'creados', 'agendados', 'conservados', 'fuera_de_plazo')}
            _guardar(recibo, registro)
            _emitir('agenda_aplicada', registro['resultado'])
            if resultado['creados'] or resultado['agendados']:
                hub.bus.notificar_cambio(hub.almacen.versiones(), ['local', 'muestras', 'productos', 'tiendas'])
            break
    _emitir('cobertura_inicial', _cobertura(hub))
    if not hub.sincronizador.esperar(1800):
        _emitir('sincronizacion_previa_en_curso', {})
        return
    corrida = hub.sincronizador.iniciar('completa', 'usuario')
    terminada = hub.sincronizador.esperar(3600)
    cobertura = _cobertura(hub)
    with hub.almacen.lector() as db:
        fila = db.execute('SELECT tipo, estado FROM sync_ejecuciones WHERE sync_id=?', (corrida['sync_id'],)).fetchone()
        if fila:
            cobertura.update(sync_tipo=fila['tipo'], sync_estado=fila['estado'])
    _emitir('cobertura', {**cobertura, 'sync_terminada': terminada})
    if terminada:
        registro.update(terminada=True, cobertura=cobertura)
        _guardar(recibo, registro)
        _comprobar_ficha(hub)


def create_app():
    from cloud.app import create_app as crear
    app = crear()
    def preparar():
        try:
            activar(app.extensions['corte_hub'], Path(os.environ['CORTE_DATA_DIR']))
        except Exception as exc:
            _emitir('error_comprobacion', {'tipo': type(exc).__name__})
    threading.Thread(target=preparar, name='agenda-vitrina-titular', daemon=True).start()
    return app
