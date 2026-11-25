"""Conversaciones privadas del taller de contenido. Una revisión representa un turno completo."""
from __future__ import annotations

from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
import time
import uuid

from flask import Response, g, jsonify, request

from cloud import chat_codex, chat_referencia
from cloud.ia_planes import cuerpo, identificador, invalido, producto
from creatorhub.errores import ErrorDominio


ESQUEMA = """
CREATE TABLE IF NOT EXISTS chats(
 scope TEXT NOT NULL, id TEXT NOT NULL, titular TEXT NOT NULL, titulo TEXT NOT NULL,
 creado_at INTEGER NOT NULL, actualizado_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(scope,id));
CREATE INDEX IF NOT EXISTS chats_historial ON chats(scope,actualizado_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS chats_titular ON chats(titular);
CREATE TABLE IF NOT EXISTS turnos(
 scope TEXT NOT NULL, chat TEXT NOT NULL, solicitud_id TEXT NOT NULL, revision INTEGER NOT NULL,
 texto TEXT NOT NULL, producto_id TEXT, creado_at INTEGER NOT NULL,
 estado TEXT NOT NULL, intento TEXT NOT NULL, iniciado_at INTEGER NOT NULL,
 respuesta TEXT, terminado_at INTEGER,
 PRIMARY KEY(scope,solicitud_id), UNIQUE(scope,chat,revision),
 FOREIGN KEY(scope,chat) REFERENCES chats(scope,id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS reclamos_codex(
 scope TEXT NOT NULL, solicitud_id TEXT NOT NULL, dispositivo TEXT NOT NULL,
 PRIMARY KEY(scope,solicitud_id), FOREIGN KEY(scope,solicitud_id) REFERENCES turnos(scope,solicitud_id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS turnos_cola_codex ON turnos(scope,estado,creado_at)
 WHERE estado IN ('codex_cola','codex_activo');
CREATE TABLE IF NOT EXISTS importados_codex(
 scope TEXT NOT NULL, chat TEXT NOT NULL, turno_id TEXT NOT NULL, solicitud_id TEXT NOT NULL,
 PRIMARY KEY(scope,chat,turno_id), FOREIGN KEY(scope,solicitud_id) REFERENCES turnos(scope,solicitud_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS imagenes_codex(
 scope TEXT NOT NULL, solicitud_id TEXT NOT NULL, orden INTEGER NOT NULL, id TEXT NOT NULL,
 mime TEXT NOT NULL, ancho INTEGER NOT NULL, alto INTEGER NOT NULL, huella TEXT NOT NULL, datos BLOB NOT NULL,
 PRIMARY KEY(scope,solicitud_id,orden), UNIQUE(scope,id),
 FOREIGN KEY(scope,solicitud_id) REFERENCES turnos(scope,solicitud_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS chat_principal_codex(
 scope TEXT PRIMARY KEY, chat TEXT NOT NULL, FOREIGN KEY(scope,chat) REFERENCES chats(scope,id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS consumo(titular TEXT NOT NULL, fecha INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS consumo_reciente ON consumo(titular,fecha);
"""
RESUMEN = ('id', 'titulo', 'creado_at', 'actualizado_at', 'revision')
CUOTA_24H = 80
VIGENCIA_INTENTO = 60


def conflicto():
    return ErrorDominio('conflicto', 'La conversación cambió. Ábrela de nuevo para continuar.', 409)


def ocupado():
    return ErrorDominio('en_proceso', 'El chat sigue preparando la respuesta. Vuelve a consultarlo en un momento.', 409)


class Conversaciones:
    def __init__(self, carpeta, ahora=time.time):
        self.ruta = Path(carpeta) / 'chat_contenido.sqlite'
        self.ahora = ahora
        with closing(sqlite3.connect(self.ruta, timeout=12)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.executescript(ESQUEMA)

    @contextmanager
    def conexion(self, escritura=False):
        with closing(sqlite3.connect(self.ruta, timeout=12)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('BEGIN IMMEDIATE' if escritura else 'BEGIN')
            yield db

    def resumen(self, db, scope, chat):
        row = db.execute('SELECT * FROM chats WHERE scope=? AND id=?', (scope, chat)).fetchone()
        if row is None:
            raise ErrorDominio('no_encontrado', 'Esta conversación no está en tu cuenta.', 404)
        return {k: row[k] for k in RESUMEN}

    def listar(self, scope, antes, *, por_codex=False):
        sql = 'SELECT id,titulo,creado_at,actualizado_at,revision FROM chats WHERE scope=?'
        params = [scope]
        with self.conexion() as db:
            if antes is not None:
                cursor = self.resumen(db, scope, identificador(antes))
                sql += ' AND (actualizado_at,id)<(?,?)'
                params.extend((cursor['actualizado_at'], cursor['id']))
            filas = db.execute(sql + ' ORDER BY actualizado_at DESC,id DESC LIMIT 31', params).fetchall()
            principal = db.execute('SELECT chat FROM chat_principal_codex WHERE scope=?', (scope,)).fetchone() if por_codex else None
        return {'conversaciones': [dict(row) for row in filas[:30]], 'siguiente': filas[29]['id'] if len(filas) > 30 else None,
                'proveedor': 'codex' if por_codex else 'gemini', 'principal': principal['chat'] if principal else None}

    def documento(self, db, scope, chat):
        doc = self.resumen(db, scope, chat)
        doc.update(mensajes=[], pendiente=None)
        adjuntos = {}
        for imagen in db.execute("""SELECT i.solicitud_id,i.id,i.mime,i.ancho,i.alto FROM turnos t
                JOIN imagenes_codex i ON i.scope=t.scope AND i.solicitud_id=t.solicitud_id
                WHERE t.scope=? AND t.chat=? ORDER BY t.revision,i.orden""", (scope, chat)):
            adjuntos.setdefault(imagen['solicitud_id'], []).append({k: imagen[k] for k in ('id','mime','ancho','alto')})
        for row in db.execute('SELECT * FROM turnos WHERE scope=? AND chat=? ORDER BY revision', (scope, chat)):
            datos = {k: row[k] for k in ('solicitud_id', 'producto_id')}
            if row['estado'] == 'completo':
                respuesta = dict(datos, rol='asistente', texto=row['respuesta'], creado_at=row['terminado_at'])
                if row['solicitud_id'] in adjuntos:
                    respuesta['imagenes'] = adjuntos[row['solicitud_id']]
                doc['mensajes'].extend([dict(datos, rol='usuario', texto=row['texto'], creado_at=row['creado_at']), respuesta])
            else:
                procesando = (row['estado'] in ('codex_cola', 'codex_activo') or
                              row['estado'] == 'procesando' and row['iniciado_at'] + VIGENCIA_INTENTO > self.ahora())
                doc['pendiente'] = {**datos, 'texto': row['texto'], 'estado': 'procesando' if procesando else 'fallido'}
        return doc

    def leer(self, scope, chat):
        with self.conexion() as db:
            return self.documento(db, scope, chat)

    def leer_imagen(self, scope, titular, chat, imagen):
        with self.conexion() as db:
            fila = db.execute("""SELECT i.mime,i.datos FROM imagenes_codex i
                JOIN turnos t ON t.scope=i.scope AND t.solicitud_id=i.solicitud_id
                JOIN chats c ON c.scope=t.scope AND c.id=t.chat
                WHERE i.scope=? AND c.titular=? AND c.id=? AND i.id=? AND t.estado='completo'""",
                (scope, titular, chat, imagen)).fetchone()
        if fila is None:
            raise ErrorDominio('no_encontrado', 'Esta imagen no está en tu conversación.', 404)
        return fila

    def reservar(self, scope, titular, chat, datos, *, por_codex=False):
        solicitud = identificador(datos.get('solicitud_id'))
        revision, texto = datos.get('revision'), datos.get('texto')
        prenda = producto(datos['producto_id']) if datos.get('producto_id') is not None else None
        if (type(revision) is not int or not 0 <= revision < 2**53 or not isinstance(texto, str)
                or not texto.strip() or len(texto.strip()) > 4000):
            raise invalido('Escribe un mensaje de hasta 4,000 caracteres y vuelve a intentarlo.')
        texto = texto.strip()
        ahora, intento = int(self.ahora()), str(uuid.uuid4())
        with self.conexion(True) as db:
            previa = db.execute('SELECT * FROM turnos WHERE scope=? AND solicitud_id=?', (scope, solicitud)).fetchone()
            if previa:
                if (previa['chat'], previa['revision'], previa['texto'], previa['producto_id']) != (chat, revision, texto, prenda):
                    raise conflicto()
                if previa['estado'] in ('completo', 'codex_cola', 'codex_activo'):
                    return self.documento(db, scope, chat), None
                por_codex = por_codex or previa['estado'] == 'codex_fallido'
                if previa['estado'] == 'procesando' and previa['iniciado_at'] + VIGENCIA_INTENTO > ahora:
                    raise ocupado()
            else:
                if revision == 0:
                    titulo = ' '.join(texto.split())[:90]
                    db.execute('INSERT OR IGNORE INTO chats VALUES(?,?,?,?,?,?,0)', (scope, chat, titular, titulo, ahora, ahora))
                resumen = self.resumen(db, scope, chat)
                if resumen['revision'] != revision or db.execute(
                        'SELECT 1 FROM turnos WHERE scope=? AND chat=? AND revision=?', (scope, chat, revision)).fetchone():
                    raise conflicto()
            db.execute('DELETE FROM consumo WHERE fecha<=?', (ahora - 86400,))
            if db.execute('SELECT COUNT(*) FROM consumo WHERE titular=?', (titular,)).fetchone()[0] >= CUOTA_24H:
                raise ErrorDominio('cuota_ia', 'Alcanzaste el límite de mensajes de IA de las últimas 24 horas.', 429)
            db.execute('INSERT INTO consumo VALUES(?,?)', (titular, ahora))
            estado = 'codex_cola' if por_codex else 'procesando'
            if previa:
                db.execute("UPDATE turnos SET estado=?, intento=?, iniciado_at=? WHERE scope=? AND solicitud_id=?",
                           (estado, intento, ahora, scope, solicitud))
            else:
                db.execute("""INSERT INTO turnos(scope,chat,solicitud_id,revision,texto,producto_id,creado_at,estado,intento,iniciado_at)
                              VALUES(?,?,?,?,?,?,?,?,?,?)""", (scope, chat, solicitud, revision, texto, prenda, ahora, estado, intento, ahora))
                db.execute('UPDATE chats SET actualizado_at=? WHERE scope=? AND id=?', (ahora, scope, chat))
            return self.documento(db, scope, chat), None if por_codex else intento

    def fallar(self, scope, solicitud, intento):
        with self.conexion(True) as db:
            db.execute("UPDATE turnos SET estado='fallido' WHERE scope=? AND solicitud_id=? AND intento=? AND estado='procesando'",
                       (scope, solicitud, intento))

    def completar(self, scope, chat, solicitud, intento, respuesta):
        ahora = int(self.ahora())
        with self.conexion(True) as db:
            cursor = db.execute("""UPDATE turnos SET estado='completo',respuesta=?,terminado_at=?
                                   WHERE scope=? AND chat=? AND solicitud_id=? AND intento=? AND estado='procesando'""",
                                (respuesta, ahora, scope, chat, solicitud, intento))
            if cursor.rowcount != 1:
                raise conflicto()
            db.execute('UPDATE chats SET actualizado_at=?,revision=revision+1 WHERE scope=? AND id=?', (ahora, scope, chat))
            return self.documento(db, scope, chat)

    def borrar_titular(self, titular):
        with self.conexion(True) as db:
            db.execute('DELETE FROM chats WHERE titular=?', (titular,))
            db.execute('DELETE FROM consumo WHERE titular=?', (titular,))


def install_chat(app, hub, alcance, scopes, planes, carpeta):
    from cloud import chat_modelo
    store = Conversaciones(carpeta)
    app.extensions['chat_contenido'] = store
    chat_codex.instalar(app, hub, alcance, scopes, planes, store)

    @app.get('/api/ia/chats/<chat>/imagenes/<imagen>')
    def imagen_conversacion(chat, imagen):
        identificador(chat)
        identificador(imagen)
        if request.args:
            raise invalido('Abre la imagen sin parámetros adicionales.')
        with hub._candado_mutacion:
            scope, _ = alcance()
            fila = store.leer_imagen(scope, scopes(g.firebase_claims)['owner_scope'], chat, imagen)
        return Response(fila['datos'], mimetype=fila['mime'])

    @app.get('/api/ia/chats')
    def listar_chats():
        if request.args.keys() - {'antes'} or len(request.args.getlist('antes')) > 1:
            raise invalido('El cursor de conversaciones no es válido.')
        with hub._candado_mutacion:
            scope, _ = alcance()
            return jsonify(store.listar(scope, request.args.get('antes'), por_codex=bool(chat_codex.dispositivo(g.firebase_claims))))

    @app.route('/api/ia/chats/<chat>', methods=['GET', 'POST'])
    def conversar(chat):
        identificador(chat)
        if request.args:
            raise invalido('Abre la conversación sin parámetros adicionales.')
        intento = None
        try:
            with hub._candado_mutacion:
                scope, _ = alcance()
                if request.method == 'GET':
                    return jsonify(store.leer(scope, chat))
                datos = cuerpo({'solicitud_id', 'revision', 'texto', 'producto_id'})
                titular = scopes(g.firebase_claims)['owner_scope']
                doc, intento = store.reservar(scope, titular, chat, datos, por_codex=bool(chat_codex.dispositivo(g.firebase_claims)))
                if intento is None:
                    return jsonify(doc), 202 if doc['pendiente'] else 200
                contexto = chat_modelo.contexto(hub, planes, scope, doc)
            # Sin candados de la cuenta ni escritores SQLite durante la llamada de red.
            if 'referencia_prenda' in contexto:
                chat_referencia.completar(hub.imagenes, contexto, en_dispositivo=False)
                with hub._candado_mutacion:
                    alcance()
            respuesta = chat_modelo.responder(doc, contexto)
            with hub._candado_mutacion:
                alcance()
                return jsonify(store.completar(scope, chat, datos['solicitud_id'], intento, respuesta))
        except Exception:
            if intento is not None:
                store.fallar(scope, datos['solicitud_id'], intento)
            raise
    return store
