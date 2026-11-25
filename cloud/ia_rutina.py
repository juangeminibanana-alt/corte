"""Borrador diario opcional. Solo el proceso dueño del volumen abre espacios autorizados."""
from contextlib import nullcontext
from datetime import timedelta
import hmac
import json
import logging
import re
import threading
import uuid

from flask import g, jsonify, request

from cloud.ia_planes import cuerpo, invalido, serializar
from creatorhub.comun import ts_local
from creatorhub.errores import ErrorDominio


INICIAL = {'activa': False, 'hora_local': '08:00', 'minutos': 60, 'cantidad': 3, 'objetivo': 'equilibrado'}
CAMPOS = set(INICIAL)
LOG = logging.getLogger(__name__)


def proxima(hora, ahora, ultima_fecha):
    dia = ts_local(ahora)
    horas, minutos = map(int, hora.split(':'))
    cita = dia.replace(hour=horas, minute=minutos, second=0, microsecond=0)
    if cita.timestamp() < ahora or dia.date().isoformat() == ultima_fecha:
        cita += timedelta(days=1)
    return int(cita.timestamp())


class Rutinas:
    def __init__(self, store, scopes, resolver, generar):
        self.store, self.scopes, self.resolver, self.generar = store, scopes, resolver, generar
        self._stop, self._hilo = threading.Event(), None
        with store.conexion(True) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS rutinas(scope TEXT PRIMARY KEY REFERENCES propietarios(scope)
                ON DELETE CASCADE, uid TEXT NOT NULL, autorizada INTEGER NOT NULL, configuracion TEXT NOT NULL,
                revision INTEGER NOT NULL, proxima INTEGER, reintentar INTEGER NOT NULL DEFAULT 0,
                ultima_fecha TEXT, ultimo_plan_id TEXT)""")
            db.execute("CREATE INDEX IF NOT EXISTS rutinas_proxima ON rutinas(proxima) WHERE proxima IS NOT NULL")

    @staticmethod
    def _ver(fila):
        return {**(json.loads(fila['configuracion']) if fila else INICIAL),
                'zona_horaria': 'America/Mexico_City', 'revision': fila['revision'] if fila else 0,
                'ultimo_plan_id': fila['ultimo_plan_id'] if fila else None, 'ultima_fecha': fila['ultima_fecha'] if fila else None,
                'proxima_at': fila['proxima'] if fila else None}

    def leer(self, scope):
        with self.store.conexion() as db:
            return self._ver(db.execute('SELECT * FROM rutinas WHERE scope=?', (scope,)).fetchone())

    def configurar(self, scope, claims, datos):
        if datos.keys() != CAMPOS | {'revision'}:
            raise invalido('Revisa la configuración de la rutina.')
        revision = datos['revision']
        config = {k: datos[k] for k in CAMPOS}
        if (type(config['activa']) is not bool or type(revision) is not int or revision < 0
                or type(config['minutos']) is not int or not 15 <= config['minutos'] <= 240
                or type(config['cantidad']) is not int or not 1 <= config['cantidad'] <= 3
                or config['objetivo'] not in ('equilibrado', 'ventas', 'muestras')
                or not isinstance(config['hora_local'], str) or not re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]', config['hora_local'])):
            raise invalido('Elige una hora de México, un objetivo y entre una y tres prendas.')
        uid, titular = claims.get('uid') or claims['sub'], self.scopes(claims)['owner_scope']
        ahora = int(self.store.ahora())
        with self.store.conexion(True) as db:
            fila = db.execute('SELECT * FROM rutinas WHERE scope=?', (scope,)).fetchone()
            vigente = self._ver(fila)
            if config == {k: vigente[k] for k in CAMPOS}:
                return vigente
            if revision != vigente['revision']:
                raise ErrorDominio('conflicto', 'La rutina cambió en otro dispositivo. Vuelve a abrir la configuración.', 409)
            siguiente = proxima(config['hora_local'], ahora, vigente['ultima_fecha']) if config['activa'] else None
            db.execute('INSERT OR IGNORE INTO propietarios VALUES(?,?)', (scope, titular))
            db.execute("""INSERT INTO rutinas(scope,uid,autorizada,configuracion,revision,proxima) VALUES(?,?,?,?,?,?)
                ON CONFLICT(scope) DO UPDATE SET autorizada=excluded.autorizada,configuracion=excluded.configuracion,
                revision=excluded.revision,proxima=excluded.proxima,reintentar=0""",
                (scope, uid, int(claims.get('auth_time') or ahora), serializar(config), revision + 1, siguiente))
            return self._ver(db.execute('SELECT * FROM rutinas WHERE scope=?', (scope,)).fetchone())

    def tick(self):
        ahora = int(self.store.ahora())
        with self.store.conexion() as db:
            pendientes = db.execute("""SELECT scope FROM rutinas WHERE proxima IS NOT NULL AND proxima<=?
                AND reintentar<=? ORDER BY proxima,scope LIMIT 20""", (ahora, ahora)).fetchall()
        for pendiente in pendientes:
            if self._stop.is_set():
                break
            try:
                self._procesar(pendiente['scope'], ahora)
            except Exception as exc:
                LOG.warning('Rutina de estudio pendiente (%s).', type(exc).__name__)

    def _procesar(self, scope, ahora):
        with self.store.conexion(True) as db:
            fila = db.execute("""UPDATE rutinas SET reintentar=? WHERE scope=? AND proxima IS NOT NULL
                AND proxima<=? AND reintentar<=? RETURNING *""", (ahora + 300, scope, ahora, ahora)).fetchone()
        if fila is None:
            return
        contexto = self.resolver(fila['uid'], fila['autorizada'])
        if contexto is None:
            return
        with contexto as hub, hub._candado_mutacion:
            with self.store.conexion() as db:
                actual = db.execute('SELECT * FROM rutinas WHERE scope=?', (scope,)).fetchone()
            if actual is None or actual['revision'] != fila['revision'] or actual['proxima'] is None:
                return
            credenciales = hub.boveda.leer()
            creador = credenciales.get('open_id') if isinstance(credenciales, dict) else None
            vigente = self.scopes({'uid': fila['uid']}, creador).get('cache_scope')
            if (not vigente or not hmac.compare_digest(scope, vigente)
                    or hub.auth.conexion().get('estado') != 'conectada'):
                return
            momento = int(self.store.ahora())
            hoy = ts_local(momento)
            fecha = hoy.date().isoformat()
            config = json.loads(actual['configuracion'])
            hora = config['hora_local']
            if hoy.strftime('%H:%M') < hora or actual['ultima_fecha'] == fecha:
                # Si el servicio pasó un día apagado, espera el horario de hoy; no genera borradores atrasados.
                with self.store.conexion(True) as db:
                    db.execute('UPDATE rutinas SET proxima=?,reintentar=0 WHERE scope=? AND revision=?',
                               (proxima(hora, momento, actual['ultima_fecha']), scope, actual['revision']))
                return
            solicitud = str(uuid.uuid5(uuid.NAMESPACE_URL, 'cutgc:estudio-rutina:' + scope + ':' + fecha))
            with self.store.conexion() as db:
                hecha = db.execute('SELECT plan FROM operaciones WHERE scope=? AND id=? AND lista=1', (scope, solicitud)).fetchone()
            if hecha is None:
                datos = {k: config[k] for k in ('minutos', 'objetivo', 'cantidad')}
                datos['solicitud_id'] = solicitud
                plan = self.store.crear(scope, datos, lambda *a, **kw: self.generar(hub, *a, **kw), origen='rutina')
                plan_id = plan['id']
            else:
                plan_id = hecha['plan']
            with self.store.conexion(True) as db:
                db.execute("""UPDATE rutinas SET proxima=?,reintentar=0,ultima_fecha=?,ultimo_plan_id=?
                   WHERE scope=? AND revision=?""", (proxima(hora, momento, fecha), fecha, plan_id, scope, actual['revision']))

    def start(self):
        if self._hilo is not None:
            return
        def bucle():
            while not self._stop.wait(30):
                try:
                    self.tick()
                except Exception as exc:
                    LOG.warning('Rutinas de estudio pendientes (%s).', type(exc).__name__)
        self._hilo = threading.Thread(target=bucle, name='corte-estudio-diario', daemon=True)
        self._hilo.start()

    def close(self):
        self._stop.set()
        if self._hilo is not None:
            self._hilo.join(timeout=30)


def install_rutina(app, store, hub, scopes, alcance, firebase, owner_hub, spaces):
    def resolver(uid, autorizada):
        if firebase is None:
            return None
        usuario = firebase.auth.get_user(uid, app=firebase.app)
        if (usuario.disabled or not usuario.email_verified or not usuario.email or
                usuario.tokens_valid_after_timestamp // 1000 > autorizada or
                not any(p.provider_id == 'google.com' for p in usuario.provider_data)):
            return None
        claims = {'uid': uid, 'sub': uid, 'email': usuario.email, 'email_verified': True,
                  'firebase': {'sign_in_provider': 'google.com'}}
        if not firebase.allowed(claims):
            return None
        if spaces is None:
            return nullcontext(owner_hub) if firebase.is_original_owner(claims) else None
        return spaces.lease(spaces.key_for(uid, is_owner=firebase.is_original_owner(claims)))

    from creatorhub.estudio_ia import generar_plan
    rutinas = Rutinas(store, scopes, resolver, generar_plan)
    app.extensions['ia_rutina'] = rutinas

    @app.route('/api/ia/planes/rutina', methods=['GET','POST'])
    def ia_rutina():
        with hub._candado_mutacion:
            scope, _ = alcance()
            if request.args:
                raise invalido('Abre la rutina desde el estudio.')
            if request.method == 'GET':
                return jsonify(rutinas.leer(scope))
            return jsonify(rutinas.configurar(scope, g.firebase_claims, cuerpo(CAMPOS | {'revision'})))
    return rutinas
