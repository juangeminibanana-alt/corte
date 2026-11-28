"""Concilia una vitrina completa con la agenda de grabación, dentro del escritor de su cuenta."""
from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from collections import Counter, defaultdict
from datetime import date, timedelta

from ..comun import fecha_local
from ..errores import ErrorDominio
from . import serial


def _clave(cuenta: str) -> str:
    return 'plan.vitrina.' + hashlib.sha256(cuenta.encode()).hexdigest()


def activa(db: sqlite3.Connection, cuenta: str | None) -> bool:
    return bool(cuenta and db.execute('SELECT 1 FROM sync_cursores WHERE clave=?', (_clave(cuenta),)).fetchone())


def _muestras_pendientes(db: sqlite3.Connection) -> list[dict]:
    filas = serial.filas(db, '''SELECT application_id, product_id, fecha_limite_at, fijada,
        solicitada_at_efectiva FROM v_muestras WHERE pendiente=1 AND etapa='por_planear' ''')
    promesas = {}
    for (texto,) in db.execute('''SELECT compromisos_json FROM avisos_tienda
            WHERE quitado_at IS NULL AND marcado_enviado_at IS NOT NULL ORDER BY marcado_enviado_at, id'''):
        promesas.update(json.loads(texto))
    for fila in filas:
        limites = []
        if fila['fecha_limite_at'] is not None:
            limites.append(date.fromisoformat(fecha_local(fila['fecha_limite_at'])))
        promesa = promesas.get(fila['application_id'])
        if promesa:
            limites.append(date.fromisoformat(promesa) - timedelta(days=2))
        fila['limite'] = min(limites, default=date.max)
    return sorted(filas, key=lambda m: (m['limite'], not m['fijada'], m['solicitada_at_efectiva'], m['application_id']))


def reconciliar(db: sqlite3.Connection, productos: dict[str, tuple[str | None, str | None]],
                cuenta: str | None, ahora: int, *, activar: bool = False) -> dict | None:
    """Una vez atendido un producto, respeta también que el titular lo mueva, desprograme o borre."""
    if not cuenta:
        return None
    clave = _clave(cuenta)
    registro = db.execute('SELECT valor FROM sync_cursores WHERE clave=?', (clave,)).fetchone()
    if registro is None and not activar:
        return None
    atendidos = set(json.loads(registro[0])) if registro else set()
    nuevos = productos.keys() - atendidos
    salida = {'activa': True, 'total': len(productos), 'creados': 0, 'agendados': 0,
              'conservados': len(productos), 'fuera_de_plazo': 0}
    if nuevos:
        _agendar(db, productos, nuevos, ahora, salida)
    if nuevos or registro is None:
        db.execute('''INSERT INTO sync_cursores(clave, valor, actualizado_at) VALUES (?, ?, ?)
            ON CONFLICT(clave) DO UPDATE SET valor=excluded.valor, actualizado_at=excluded.actualizado_at''',
                   (clave, json.dumps(sorted(atendidos | nuevos), separators=(',', ':')), ahora))
    return salida


def _agendar(db: sqlite3.Connection, productos: dict, nuevos: set[str], ahora: int, salida: dict) -> None:
    preferencias = serial.leer_preferencias(db)
    dias = set(preferencias['dias_videos'])
    capacidad = preferencias['capacidad_videos_dia']
    if not dias or not dias <= set(range(7)) or not 1 <= capacidad <= 10:
        raise ErrorDominio('parametros_invalidos', 'Revisa tus días de grabación y videos por día.', http=422)
    dia = date.fromisoformat(fecha_local(ahora))
    ocupados = Counter()
    planes = defaultdict(list)
    for plan in serial.filas(db, '''SELECT p.id, COALESCE(p.product_id, m.product_id) AS product_id,
            p.estado, p.fecha_plan, p.application_id FROM plan_videos p
            LEFT JOIN muestras m ON m.application_id=p.application_id WHERE p.eliminado=0
            ORDER BY p.fijada DESC, p.orden, p.creado_at, p.id'''):
        if plan['fecha_plan'] and plan['estado'] in ('planeada', 'video_listo', 'programada'):
            ocupados[plan['fecha_plan']] += 1
        planes[plan['product_id']].append(plan)

    # La fecha ya elegida para un borrador del lote también se conserva al llevarlo a «planeada».
    # Se reserva antes de repartir los huecos a los artículos nuevos.
    for pid in nuevos:
        if planes[pid] and all(p['estado'] == 'por_planear' for p in planes[pid]):
            for plan in planes[pid]:
                if plan['fecha_plan']:
                    ocupados[plan['fecha_plan']] += 1

    def siguiente() -> str:
        nonlocal dia
        while dia.weekday() not in dias or ocupados[dia.isoformat()] >= capacidad:
            dia += timedelta(days=1)
        fecha = dia.isoformat()
        ocupados[fecha] += 1
        return fecha

    muestras = _muestras_pendientes(db)
    por_producto = {}
    orden = []
    for muestra in muestras:
        pid = muestra['product_id']
        if pid not in por_producto:
            por_producto[pid] = muestra
            orden.append(pid)
    orden.extend(pid for pid in productos if pid not in por_producto)
    for pid in orden:
        muestra = por_producto.get(pid)
        # Los compromisos de muestras ajenas a este lote conservan hueco antes de los videos de vitrina.
        if pid not in nuevos:
            if muestra and not any(p['fecha_plan'] for p in planes[pid]):
                siguiente()
            continue
        existentes = planes[pid]
        if any(p['estado'] != 'por_planear' for p in existentes):
            continue
        previo = next((p for p in existentes if muestra and p['application_id'] == muestra['application_id']),
                      existentes[0] if existentes else None)
        fecha = previo['fecha_plan'] if previo else None
        if not fecha:
            fecha = siguiente()
        if previo:
            db.execute('''UPDATE plan_videos SET fecha_plan=?, estado='planeada', rev=rev+1,
                       actualizado_at=?, dispositivo_id='vitrina' WHERE id=?''', (fecha, ahora, previo['id']))
            salida['agendados'] += 1
        else:
            titulo, tienda = productos[pid]
            aid = muestra['application_id'] if muestra else None
            db.execute('''INSERT INTO plan_videos(id, application_id, product_id, tienda_key, titulo, fecha_plan,
                    estado, en_cohorte_desde_at, creado_at, actualizado_at, dispositivo_id)
                VALUES (?,?,?,?,?,?,'planeada',(SELECT en_cohorte_desde_at FROM muestras WHERE application_id=?),?,?,'vitrina')''',
                       (str(uuid.uuid4()), aid, pid, tienda, (titulo or 'Producto ' + pid)[:200], fecha, aid, ahora, ahora))
            salida['creados'] += 1
        salida['conservados'] -= 1
        if muestra and date.fromisoformat(fecha) > muestra['limite']:
            salida['fuera_de_plazo'] += 1
