"""Entrega los turnos del chat al dispositivo registrado que aloja el proyecto de Codex."""
from __future__ import annotations

import hmac
import os
import re
import uuid

from flask import g, jsonify, request

from cloud import chat_imagenes, chat_modelo, chat_referencia
from cloud.ia_planes import cuerpo, identificador, invalido
from creatorhub.errores import ErrorDominio


VIGENCIA_RECLAMO = 600
MAX_RESPUESTA = 48000


def dispositivo(claims):
    if os.environ.get('CORTE_MULTI_CREATOR') == '1':
        titular = os.environ.get('CORTE_OWNER_UID')
        if not titular or (claims or {}).get('uid') != titular:
            return ''
    return os.environ.get('CORTE_CHAT_CODEX_DEVICE', '').strip()


def ocupado():
    return ErrorDominio('reclamo_cambio', 'El turno ya cambió. Comprueba el trabajo pendiente.', 409)


def antecedentes(mensajes):
    anteriores, restante = [], 16000
    for mensaje in reversed(mensajes[-16:]):
        texto = (mensaje['texto'] or ('Imagen generada con Codex.' if mensaje.get('imagenes') else ''))[:restante]
        if not texto:
            break
        anteriores.append({'rol': mensaje['rol'], 'texto': texto})
        restante -= len(texto)
    return anteriores[::-1]


def tomar(store, scope, titular, equipo, hub, planes, reanudar=False):
    ahora = int(store.ahora())
    with store.conexion(True) as db:
        columnas = """SELECT t.chat,t.solicitud_id,t.texto,c.titulo,t.intento FROM turnos t
                      JOIN chats c ON c.scope=t.scope AND c.id=t.chat"""
        turno = None
        if reanudar:
            turno = db.execute(columnas + """ JOIN reclamos_codex r ON r.scope=t.scope AND r.solicitud_id=t.solicitud_id
                    WHERE t.scope=? AND c.titular=? AND t.estado='codex_activo' AND r.dispositivo=?
                    ORDER BY t.iniciado_at,t.rowid LIMIT 1""", (scope, titular, equipo)).fetchone()
        intento = turno['intento'] if turno else str(uuid.uuid4())
        if turno is None:
            turno = db.execute(columnas + """ WHERE t.scope=? AND c.titular=?
                AND (t.estado='codex_cola' OR (t.estado='codex_activo' AND t.iniciado_at<=?))
                ORDER BY t.creado_at,t.rowid LIMIT 1""", (scope, titular, ahora - VIGENCIA_RECLAMO)).fetchone()
        if turno is None:
            return None
        chat, solicitud = turno['chat'], turno['solicitud_id']
        doc = store.documento(db, scope, chat)
        contexto = chat_modelo.contexto(hub, planes, scope, doc)
        # Un hilo de Codex recién creado también puede continuar un chat guardado con otro proveedor.
        if doc['mensajes'] and not db.execute("""SELECT 1 FROM turnos t JOIN reclamos_codex r
                ON r.scope=t.scope AND r.solicitud_id=t.solicitud_id
                WHERE t.scope=? AND t.chat=? AND t.estado='completo' LIMIT 1""", (scope, chat)).fetchone():
            importados = {r['solicitud_id'] for r in db.execute(
                'SELECT solicitud_id FROM importados_codex WHERE scope=? AND chat=?', (scope, chat))}
            previos = antecedentes([m for m in doc['mensajes'] if m['solicitud_id'] not in importados])
            if previos:
                contexto['historial_previo'] = previos
        db.execute("""UPDATE turnos SET estado='codex_activo', intento=?, iniciado_at=?
                      WHERE scope=? AND solicitud_id=?""", (intento, ahora, scope, solicitud))
        db.execute("""INSERT INTO reclamos_codex(scope,solicitud_id,dispositivo) VALUES(?,?,?)
                      ON CONFLICT(scope,solicitud_id) DO UPDATE SET dispositivo=excluded.dispositivo""",
                   (scope, solicitud, equipo))
        return {**dict(turno), 'intento': intento, 'contexto': contexto}


def terminar(store, scope, titular, equipo, datos, respuesta, imagenes=()):
    chat, solicitud, intento = (identificador(datos.get(k)) for k in ('chat', 'solicitud_id', 'intento'))
    estado = 'codex_fallido' if respuesta is None else 'completo'
    ahora = int(store.ahora())
    with store.conexion(True) as db:
        turno = db.execute("""SELECT t.estado,t.intento,t.respuesta FROM turnos t
            JOIN chats c ON c.scope=t.scope AND c.id=t.chat
            JOIN reclamos_codex r ON r.scope=t.scope AND r.solicitud_id=t.solicitud_id
            WHERE t.scope=? AND c.titular=? AND t.chat=? AND t.solicitud_id=? AND r.dispositivo=?""",
            (scope, titular, chat, solicitud, equipo)).fetchone()
        if turno is None or turno['intento'] != intento:
            raise ocupado()
        if turno['estado'] == estado and turno['respuesta'] == respuesta:
            if chat_imagenes.coinciden(db, scope, solicitud, imagenes):
                return
            raise ocupado()
        if turno['estado'] != 'codex_activo':
            raise ocupado()
        db.execute("""UPDATE turnos SET estado=?,respuesta=?,terminado_at=?
                      WHERE scope=? AND solicitud_id=?""", (estado, respuesta, ahora, scope, solicitud))
        if respuesta is not None:
            chat_imagenes.guardar(db, scope, solicitud, imagenes)
            db.execute('UPDATE chats SET actualizado_at=?,revision=revision+1 WHERE scope=? AND id=?', (ahora, scope, chat))


def texto_valido(datos, campo, limite):
    valor = datos.get(campo)
    if not isinstance(valor, str) or len(valor) > limite or not valor.strip():
        raise invalido(f'Revisa el campo {campo}. Debe contener entre 1 y {limite} caracteres.')
    return valor.strip()


def contenido_respuesta(datos):
    imagenes = chat_imagenes.validar(datos.get('imagenes', []))
    if imagenes and datos.get('respuesta', '') == '':
        return '', imagenes
    return texto_valido(datos, 'respuesta', MAX_RESPUESTA), imagenes


def asegurar_chat(db, scope, titular, chat, titulo, ahora, *, principal):
    db.execute("""INSERT OR IGNORE INTO chats(scope,id,titular,titulo,creado_at,actualizado_at)
                  VALUES(?,?,?,?,?,?)""", (scope, chat, titular, titulo, ahora, ahora))
    fila = db.execute('SELECT revision FROM chats WHERE scope=? AND id=? AND titular=?', (scope, chat, titular)).fetchone()
    if fila is None:
        raise ocupado()
    if principal:
        db.execute('INSERT OR IGNORE INTO chat_principal_codex(scope,chat) VALUES(?,?)', (scope, chat))
        vinculo = db.execute('SELECT chat FROM chat_principal_codex WHERE scope=?', (scope,)).fetchone()
        if vinculo['chat'] != chat:
            raise ErrorDominio('principal_distinto', 'Ya existe otra conversación principal para esta cuenta.', 409)
    return fila['revision']


def importar(store, scope, titular, datos):
    chat = identificador(datos.get('chat'))
    externo = datos.get('turno_id')
    if not isinstance(externo, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}', externo):
        raise invalido('El turno de Codex requiere un identificador válido.')
    if 'principal' in datos and type(datos['principal']) is not bool:
        raise invalido('Indica si es la conversación principal.')
    titulo = texto_valido(datos, 'titulo', 90)
    texto = texto_valido(datos, 'texto', 12000)
    respuesta, imagenes = contenido_respuesta(datos)
    ahora = int(store.ahora())
    with store.conexion(True) as db:
        revision = asegurar_chat(db, scope, titular, chat, titulo, ahora, principal=datos.get('principal', False))
        previo = db.execute("""SELECT t.texto,t.respuesta,t.solicitud_id FROM importados_codex i
            JOIN turnos t ON t.scope=i.scope AND t.solicitud_id=i.solicitud_id
            WHERE i.scope=? AND i.chat=? AND i.turno_id=?""", (scope, chat, externo)).fetchone()
        if previo:
            if ((previo['texto'], previo['respuesta']) != (texto, respuesta)
                    or not chat_imagenes.coinciden(db, scope, previo['solicitud_id'], imagenes)):
                raise ocupado()
            return
        if db.execute("SELECT 1 FROM turnos WHERE scope=? AND chat=? AND estado<>'completo' LIMIT 1", (scope, chat)).fetchone():
            raise ErrorDominio('en_proceso', 'Espera a que termine el turno pendiente antes de importar el siguiente.', 409)
        solicitud = str(uuid.uuid4())
        db.execute("""INSERT INTO turnos(scope,chat,solicitud_id,revision,texto,creado_at,estado,intento,iniciado_at,respuesta,terminado_at)
                      VALUES(?,?,?,?,?,?,'completo',?,?,?,?)""",
                   (scope, chat, solicitud, revision, texto, ahora, str(uuid.uuid4()), ahora, respuesta, ahora))
        db.execute('INSERT INTO importados_codex(scope,chat,turno_id,solicitud_id) VALUES(?,?,?,?)', (scope, chat, externo, solicitud))
        chat_imagenes.guardar(db, scope, solicitud, imagenes)
        db.execute('UPDATE chats SET actualizado_at=?,revision=revision+1 WHERE scope=? AND id=?', (ahora, scope, chat))


def instalar(app, hub, alcance, scopes, planes, store):
    def identidad():
        equipo = (getattr(g, 'native_actor', None) or {}).get('device_id', '')
        registrado = dispositivo(getattr(g, 'firebase_claims', None))
        if not equipo or not registrado or not hmac.compare_digest(equipo, registrado):
            raise ErrorDominio('puente_no_autorizado', 'Esta operación requiere el equipo vinculado a Codex.', 403)
        if request.args:
            raise invalido('Envía los datos en el cuerpo de la solicitud.')
        scope, _ = alcance()
        return scope, scopes(g.firebase_claims)['owner_scope'], equipo

    @app.post('/api/ia/codex/tomar')
    def tomar_codex():
        with hub._candado_mutacion:
            scope, titular, equipo = identidad()
            reanudar = cuerpo({'reanudar'}).get('reanudar', False)
            if type(reanudar) is not bool:
                raise invalido('Indica si quieres reanudar el trabajo activo.')
            trabajo = tomar(store, scope, titular, equipo, hub, planes, reanudar)
        if trabajo and 'referencia_prenda' in trabajo['contexto']:
            chat_referencia.completar(hub.imagenes, trabajo['contexto'], en_dispositivo=True)
            with hub._candado_mutacion:
                identidad()
                with store.conexion() as db:
                    vigente = db.execute("""SELECT 1 FROM turnos t
                        JOIN reclamos_codex r ON r.scope=t.scope AND r.solicitud_id=t.solicitud_id
                        WHERE t.scope=? AND t.solicitud_id=? AND t.intento=? AND r.dispositivo=?
                        AND t.estado='codex_activo' AND t.iniciado_at>?""",
                        (scope, trabajo['solicitud_id'], trabajo['intento'], equipo,
                         int(store.ahora()) - VIGENCIA_RECLAMO)).fetchone()
                if not vigente:
                    trabajo = None
        return jsonify(trabajo=trabajo)

    @app.post('/api/ia/codex/completar')
    def completar_codex():
        with hub._candado_mutacion:
            scope, titular, equipo = identidad()
            datos = cuerpo({'chat', 'solicitud_id', 'intento', 'respuesta', 'imagenes'})
            respuesta, imagenes = contenido_respuesta(datos)
            terminar(store, scope, titular, equipo, datos, respuesta, imagenes)
        return jsonify(ok=True)

    @app.post('/api/ia/codex/fallar')
    def fallar_codex():
        with hub._candado_mutacion:
            scope, titular, equipo = identidad()
            terminar(store, scope, titular, equipo, cuerpo({'chat', 'solicitud_id', 'intento'}), None)
        return jsonify(ok=True)

    @app.post('/api/ia/codex/importar')
    def importar_codex():
        with hub._candado_mutacion:
            scope, titular, _ = identidad()
            importar(store, scope, titular, cuerpo({'chat','turno_id','texto','respuesta','titulo','principal','imagenes'}))
        return jsonify(ok=True)

    @app.post('/api/ia/codex/vincular')
    def vincular_codex():
        with hub._candado_mutacion:
            scope, titular, _ = identidad()
            datos = cuerpo({'chat', 'titulo'})
            chat = identificador(datos.get('chat'))
            titulo = texto_valido(datos, 'titulo', 90)
            with store.conexion(True) as db:
                asegurar_chat(db, scope, titular, chat, titulo, int(store.ahora()), principal=True)
        return jsonify(ok=True)
