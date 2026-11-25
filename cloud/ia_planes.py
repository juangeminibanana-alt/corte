"""Planes de grabación del estudio. El alcance identifica la pareja Google/TikTok."""
from __future__ import annotations

from contextlib import closing, contextmanager, nullcontext
import hashlib
import hmac
import json
from pathlib import Path
import re
import sqlite3
import time
import uuid

from flask import g, jsonify, request

from creatorhub.errores import ErrorDominio


def serializar(valor):
    return json.dumps(valor, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def huella(texto):
    return hashlib.sha256(texto.encode('utf-8')).hexdigest()


def invalido(mensaje):
    return ErrorDominio('parametros_invalidos', mensaje, 422)


def identificador(valor):
    if not isinstance(valor, str) or not re.fullmatch(
            r'[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', valor):
        raise invalido('Falta un identificador válido. Actualiza la pantalla e inténtalo de nuevo.')
    return valor


def producto(valor):
    if not isinstance(valor, str) or not re.fullmatch(r'[0-9]{1,25}', valor):
        raise invalido('Elige una prenda del plan.')
    return valor


def cuerpo(campos):
    entrada = request.get_json(silent=True)
    if not isinstance(entrada, dict) or entrada.keys() - campos:
        raise invalido('Revisa los campos de la solicitud.')
    return entrada


def validar_guion(guion):
    if not isinstance(guion, dict) or guion.keys() != {'gancho', 'tomas', 'texto', 'descripcion'}:
        raise invalido('Completa las cuatro partes del guion.')
    def texto(valor, limite):
        if not isinstance(valor, str) or not valor.strip() or len(valor) > limite:
            raise invalido('Revisa la extensión y el contenido del guion.')
        return valor.strip()
    tomas = guion['tomas']
    if not isinstance(tomas, list) or not 1 <= len(tomas) <= 8:
        raise invalido('Incluye de una a ocho tomas.')
    return {'gancho': texto(guion['gancho'], 300), 'tomas': [texto(x, 400) for x in tomas],
            'texto': texto(guion['texto'], 4000), 'descripcion': texto(guion['descripcion'], 2000)}


ESQUEMA = """
CREATE TABLE IF NOT EXISTS propietarios(scope TEXT PRIMARY KEY, titular TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS planes(
 scope TEXT NOT NULL, id TEXT NOT NULL, creado INTEGER NOT NULL, doc TEXT NOT NULL, PRIMARY KEY(scope,id));
CREATE INDEX IF NOT EXISTS planes_fecha ON planes(scope,creado DESC,id DESC);
CREATE TABLE IF NOT EXISTS operaciones(
 scope TEXT NOT NULL, id TEXT NOT NULL, firma TEXT NOT NULL, plan TEXT NOT NULL,
 iniciada INTEGER NOT NULL, modelo INTEGER NOT NULL DEFAULT 0, lista INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(scope,id));
CREATE INDEX IF NOT EXISTS operacion_fecha ON operaciones(scope,iniciada) WHERE modelo=1;
CREATE TABLE IF NOT EXISTS enlaces(
 scope TEXT NOT NULL, plan TEXT NOT NULL, producto TEXT NOT NULL, archivo TEXT NOT NULL, solicitud TEXT NOT NULL, ficha TEXT NOT NULL,
 estado_video TEXT, publicado_at INTEGER, comprobado_at INTEGER,
 PRIMARY KEY(scope,plan,producto), UNIQUE(scope,archivo),
 FOREIGN KEY(scope,plan) REFERENCES planes(scope,id) ON DELETE CASCADE);
"""


class Planes:
    def __init__(self, carpeta, ahora=time.time):
        self.ruta = Path(carpeta) / 'estudio_ia.sqlite'
        self.ahora = ahora
        with closing(sqlite3.connect(self.ruta, timeout=15)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.executescript(ESQUEMA)

    @contextmanager
    def conexion(self, escritura=False):
        with closing(sqlite3.connect(self.ruta, timeout=15)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('BEGIN IMMEDIATE' if escritura else 'BEGIN')
            yield db

    @staticmethod
    def uno(db, scope, plan_id):
        fila = db.execute('SELECT doc FROM planes WHERE scope=? AND id=?', (scope, plan_id)).fetchone()
        if fila is None:
            raise ErrorDominio('no_encontrado', 'No se encontró ese plan en tu cuenta.', 404)
        return json.loads(fila['doc'])

    def listar(self, scope, antes=None):
        consulta = 'SELECT id,doc FROM planes WHERE scope=?'
        params = [scope]
        with self.conexion() as db:
            if antes:
                cursor = self.uno(db, scope, identificador(antes))
                consulta += ' AND (creado,id)<(?,?)'
                params.extend([cursor['creado_at'], cursor['id']])
            filas = db.execute(consulta + ' ORDER BY creado DESC,id DESC LIMIT 31', params).fetchall()
        return {'planes': [json.loads(f['doc']) for f in filas[:30]], 'siguiente': filas[29]['id'] if len(filas) > 30 else None}

    @staticmethod
    def anterior(db, scope, solicitud, firma):
        fila = db.execute('SELECT * FROM operaciones WHERE scope=? AND id=?', (scope, solicitud)).fetchone()
        if fila is not None and fila['firma'] != firma:
            raise ErrorDominio('conflicto', 'Este identificador ya corresponde a otra solicitud.', 409)
        return fila

    def crear(self, scope, entrada, generar, *, origen='manual', cuenta_vigente=nullcontext, titular=None):
        solicitud = identificador(entrada.get('solicitud_id'))
        minutos, objetivo, cantidad = entrada.get('minutos'), entrada.get('objetivo'), entrada.get('cantidad', 3)
        if (type(minutos) is not int or not 15 <= minutos <= 240 or type(cantidad) is not int or not 1 <= cantidad <= 3
                or objetivo not in ('equilibrado', 'ventas', 'muestras')):
            raise invalido('Elige entre 15 y 240 minutos, un objetivo y entre una y tres prendas.')
        elegida = producto(entrada['producto_id']) if entrada.get('producto_id') is not None else None
        enfoque = entrada.get('enfoque', '')
        if not isinstance(enfoque, str) or len(enfoque.strip()) > 280:
            raise invalido('El enfoque puede contener hasta 280 caracteres.')
        enfoque = enfoque.strip()
        firma = huella(serializar(['crear', origen, minutos, objetivo, cantidad, elegida, enfoque]))
        ahora = int(self.ahora())
        with cuenta_vigente(), self.conexion(True) as db:
            if titular is not None:
                db.execute('INSERT OR IGNORE INTO propietarios VALUES(?,?)', (scope, titular))
            previa = self.anterior(db, scope, solicitud, firma)
            if previa:
                if previa['lista']:
                    return self.uno(db, scope, previa['plan'])
                if ahora - previa['iniciada'] < 90:
                    raise ErrorDominio('en_proceso', 'CUTGC ya está preparando este plan. Actualiza en un momento.', 409)
                # Un proceso interrumpido puede haber consumido ya la invocación externa.
                plan_id, permitir_modelo = previa['plan'], False
                db.execute('UPDATE operaciones SET iniciada=? WHERE scope=? AND id=?', (ahora, scope, solicitud))
            else:
                plan_id = str(uuid.uuid4())
                usadas = db.execute('SELECT COUNT(*) FROM operaciones WHERE scope=? AND modelo=1 AND iniciada>?',
                                    (scope, ahora - 86400)).fetchone()[0]
                permitir_modelo = usadas < 12
                db.execute('INSERT INTO operaciones(scope,id,firma,plan,iniciada,modelo) VALUES(?,?,?,?,?,?)',
                           (scope, solicitud, firma, plan_id, ahora, int(permitir_modelo)))
        try:
            propuesta = generar(minutos, objetivo, cantidad=cantidad, producto_id=elegida, permitir_modelo=permitir_modelo,
                                **({'enfoque': enfoque} if enfoque else {}))
            plan = {**propuesta, 'id': plan_id, 'creado_at': ahora, 'actualizado_at': ahora, 'revision': 1,
                    'estado': 'borrador', 'origen': origen, 'historial': [{'accion': 'crear', 'fecha': ahora}]}
            if enfoque:
                plan['enfoque'] = enfoque
            with cuenta_vigente(), self.conexion(True) as db:
                previa = self.anterior(db, scope, solicitud, firma)
                if previa is None or previa['plan'] != plan_id:
                    raise ErrorDominio('conflicto', 'La solicitud de este plan ya no está vigente.', 409)
                if previa['lista']:
                    return self.uno(db, scope, plan_id)
                if previa['iniciada'] != ahora:
                    raise ErrorDominio('en_proceso', 'Se está recuperando la generación de este plan.', 409)
                db.execute('INSERT INTO planes VALUES(?,?,?,?)', (scope, plan_id, ahora, serializar(plan)))
                db.execute('UPDATE operaciones SET lista=1 WHERE scope=? AND id=?', (scope, solicitud))
            return plan
        except Exception:
            with self.conexion(True) as db:
                db.execute('UPDATE operaciones SET iniciada=0 WHERE scope=? AND id=? AND plan=? AND iniciada=? AND lista=0',
                           (scope, solicitud, plan_id, ahora))
            raise

    def modificar(self, scope, plan_id, entrada):
        solicitud = identificador(entrada.get('solicitud_id'))
        accion, revision = entrada.get('accion'), entrada.get('revision')
        campos = {'aprobar': set(), 'grabada': {'producto_id'}, 'editar': {'producto_id', 'guion'},
                  'sustituir': {'producto_id', 'reemplazo_id'}}
        if (not isinstance(accion, str) or accion not in campos or type(revision) is not int or revision < 1 or
                entrada.keys() != {'solicitud_id', 'accion', 'revision'} | campos[accion]):
            raise invalido('La acción del plan no es válida.')
        firma = huella(serializar([plan_id, entrada]))
        ahora = int(self.ahora())
        with self.conexion(True) as db:
            plan = self.uno(db, scope, plan_id)
            if self.anterior(db, scope, solicitud, firma):
                return plan
            if plan['revision'] != revision:
                raise ErrorDominio('conflicto', 'El plan cambió en otro dispositivo. Vuelve a abrirlo para continuar.', 409)
            if (accion == 'grabada') != (plan['estado'] == 'aprobado'):
                raise ErrorDominio('conflicto', 'Esta acción no corresponde al estado del plan.', 409)
            evento = {'accion': accion, 'fecha': ahora}
            if accion == 'aprobar':
                if not plan['propuestas']:
                    raise invalido('Añade al menos una prenda antes de aprobar.')
                plan['estado'] = 'aprobado'
            else:
                prenda = producto(entrada['producto_id'])
                evento['producto_id'] = prenda
                elegida = next((p for p in plan['propuestas'] if p['producto_id'] == prenda), None)
                if elegida is None:
                    raise invalido('La prenda ya no está en este plan.')
                if accion == 'editar':
                    elegida['guion'] = validar_guion(entrada['guion'])
                elif accion == 'grabada':
                    elegida['grabada'] = True
                else:
                    reemplazo = producto(entrada['reemplazo_id'])
                    otra = next((p for p in plan['alternativas'] if p['producto_id'] == reemplazo), None)
                    if otra is None:
                        raise invalido('Elige una de las alternativas del plan.')
                    plan['alternativas'][plan['alternativas'].index(otra)] = elegida
                    plan['propuestas'][plan['propuestas'].index(elegida)] = otra
                    evento['reemplazo_id'] = reemplazo
            plan['historial'].append(evento)
            plan.update(revision=revision + 1, actualizado_at=ahora)
            db.execute('UPDATE planes SET doc=? WHERE scope=? AND id=?', (serializar(plan), scope, plan_id))
            db.execute('INSERT INTO operaciones(scope,id,firma,plan,iniciada,lista) VALUES(?,?,?,?,?,1)',
                       (scope, solicitud, firma, plan_id, ahora))
        return plan

    def borrar_titular(self, titular):
        with self.conexion(True) as db:
            for tabla in ('planes', 'operaciones'):
                db.execute(f'DELETE FROM {tabla} WHERE scope IN (SELECT scope FROM propietarios WHERE titular=?)', (titular,))
            db.execute('DELETE FROM propietarios WHERE titular=?', (titular,))


def install_ia_routes(app, hub, scopes, carpeta):
    store = Planes(carpeta)
    app.extensions['ia_planes'] = store

    def alcance():
        esperado = request.headers.get('X-Corte-Cache-Scope', '')
        identidad = hub.boveda.leer().get('open_id')
        real = scopes(getattr(g, 'firebase_claims', None), identidad).get('cache_scope')
        if not real or not re.fullmatch(r'[0-9a-f]{64}', esperado) or not hmac.compare_digest(esperado, real):
            raise ErrorDominio('cuenta_cambio_sin_aplicar', 'Actualiza la cuenta de TikTok Shop antes de abrir el estudio.', 409)
        return real, identidad

    @app.route('/api/ia/planes', methods=['GET', 'POST'])
    def ia_lista_planes():
        with hub._candado_mutacion:
            scope, _ = alcance()
            if request.method == 'GET':
                if request.args.keys() - {'antes'} or len(request.args.getlist('antes')) > 1:
                    raise invalido('El cursor del historial no es válido.')
                return jsonify(store.listar(scope, request.args.get('antes')))
            if request.args:
                raise invalido('Envía los datos del plan en el formulario.')
            datos = cuerpo({'solicitud_id', 'minutos', 'objetivo', 'cantidad', 'producto_id', 'enfoque'})
            titular = scopes(g.firebase_claims)['owner_scope']

        @contextmanager
        def cuenta_vigente():
            with hub._candado_mutacion:
                alcance()
                yield

        from creatorhub.estudio_ia import generar_plan

        def generar(*args, **kwargs):
            return generar_plan(hub, *args, **kwargs, lectura_cuenta=cuenta_vigente)

        return jsonify(store.crear(scope, datos, generar, cuenta_vigente=cuenta_vigente, titular=titular))

    @app.route('/api/ia/planes/<uuid:ident>', methods=['GET', 'POST'])
    def ia_un_plan(ident):
        with hub._candado_mutacion:
            scope, _ = alcance()
            if request.args:
                raise invalido('Abre el plan desde el estudio.')
            if request.method == 'GET':
                with store.conexion() as db:
                    return jsonify(store.uno(db, scope, str(ident)))
            datos = cuerpo({'solicitud_id', 'revision', 'accion', 'producto_id', 'guion', 'reemplazo_id'})
            return jsonify(store.modificar(scope, str(ident), datos))

    @app.get('/api/ia/planes/<uuid:ident>/resultados')
    def ia_resultados(ident):
        from cloud.ia_resultados import resultados
        with hub._candado_mutacion:
            scope, creador = alcance()
            if (request.args.keys() - {'dias'} or len(request.args.getlist('dias')) > 1 or
                    request.args.get('dias', '7') not in ('7', '14')):
                raise invalido('Elige una ventana de 7 o 14 días.')
            return jsonify(resultados(store, hub, scope, creador, str(ident), int(request.args.get('dias', '7'))))
    return store, alcance
