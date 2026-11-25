"""Sincroniza los chats asociados a este proyecto de Codex desde el Windows del creador."""
from __future__ import annotations

import argparse
from contextlib import closing, contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import time
from types import SimpleNamespace
from uuid import UUID

from .cliente_nativo import BovedaDispositivo, ClienteNativo, HttpsCorte, codificar
from . import chat_ficha_publica
from .config import NOMBRE_TECNICO


def identificador(valor):
    if not isinstance(valor, str) or str(UUID(valor)) != valor:
        raise ValueError('Identificador no válido.')
    return valor


@dataclass(frozen=True)
class Configuracion:
    proyecto: Path
    scope: str
    chat_inicial: str
    hilo_inicial: str
    titulo_inicial: str
    permitir_cola_escritorio: bool = False

    @classmethod
    def cargar(cls, ruta):
        datos = json.loads(ruta.read_text(encoding='utf-8-sig'))
        proyecto = Path(datos['proyecto'])
        if not proyecto.is_absolute() or not proyecto.is_dir() or not re.fullmatch(r'[0-9a-f]{64}', datos['scope']):
            raise ValueError('El proyecto o la identidad de CUTGC no son válidos.')
        titulo = datos.get('titulo_inicial', 'Taller de contenido · TIKTOKSHOP')
        if not isinstance(titulo, str) or not 1 <= len(titulo.strip()) <= 90:
            raise ValueError('El chat del proyecto debe tener un título de hasta 90 caracteres.')
        permitir_cola = datos.get('permitir_cola_escritorio', False)
        if type(permitir_cola) is not bool:
            raise ValueError('El permiso de la cola debe ser un booleano en la configuración local.')
        return cls(proyecto.resolve(), datos['scope'], identificador(datos['chat_inicial']),
                   identificador(datos['hilo_inicial']), titulo.strip(), permitir_cola)


class Vinculos:
    """El archivo pertenece a una sola configuración, aun si cambian los datos de inicio."""
    def __init__(self, ruta, config):
        self.ruta = ruta
        with self.db() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS identidad(
                  id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT, proyecto TEXT, chat TEXT, hilo TEXT);
                CREATE TABLE IF NOT EXISTS cuenta_codex(
                  id INTEGER PRIMARY KEY CHECK(id=1), huella TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS hilos(
                  chat TEXT PRIMARY KEY, hilo TEXT UNIQUE NOT NULL, titulo TEXT NOT NULL, observado INTEGER DEFAULT 0);
                CREATE TABLE IF NOT EXISTS respuestas(
                  solicitud TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES hilos(chat), huella TEXT NOT NULL,
                  respuesta TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS importados(
                  chat TEXT NOT NULL REFERENCES hilos(chat), turno TEXT NOT NULL, PRIMARY KEY(chat, turno));
                CREATE TABLE IF NOT EXISTS incidencias_entrega(
                  chat TEXT NOT NULL REFERENCES hilos(chat), accion TEXT NOT NULL, turno TEXT NOT NULL,
                  estado TEXT NOT NULL, PRIMARY KEY(chat,accion,turno));
            ''')
            if 'imagenes' not in {fila[1] for fila in db.execute('PRAGMA table_info(respuestas)')}:
                db.execute('ALTER TABLE respuestas ADD COLUMN imagenes TEXT')
            esperado = (config.scope, os.path.normcase(str(config.proyecto)), config.chat_inicial, config.hilo_inicial)
            db.execute('INSERT OR IGNORE INTO identidad VALUES(1,?,?,?,?)', esperado)
            if db.execute('SELECT scope,proyecto,chat,hilo FROM identidad WHERE id=1').fetchone() != esperado:
                raise ValueError('Esta carpeta ya pertenece a otra cuenta, proyecto o conversación principal.')
            self.vincular(db, config.chat_inicial, config.hilo_inicial, config.titulo_inicial)

    def verificar_cuenta_codex(self, huella):
        if not isinstance(huella, str) or not re.fullmatch(r'[0-9a-f]{64}', huella):
            raise ValueError('No se pudo verificar la cuenta de Codex.')
        with self.db() as db:
            db.execute('INSERT OR IGNORE INTO cuenta_codex VALUES(1,?)', (huella,))
            if db.execute('SELECT huella FROM cuenta_codex WHERE id=1').fetchone() != (huella,):
                raise ValueError('La cuenta abierta en Codex cambió.')

    @contextmanager
    def db(self):
        with closing(sqlite3.connect(self.ruta, timeout=10)) as db, db:
            db.execute('PRAGMA foreign_keys=ON')
            yield db

    @staticmethod
    def vincular(db, chat, hilo, titulo):
        db.execute('INSERT INTO hilos(chat,hilo,titulo) VALUES(?,?,?) ON CONFLICT(chat) DO NOTHING',
                   (chat, identificador(hilo), titulo))
        if db.execute('SELECT hilo FROM hilos WHERE chat=?', (chat,)).fetchone() != (hilo,):
            raise ValueError('El chat ya está vinculado a otro hilo.')

    def hilo(self, chat, titulo, transporte):
        with self.db() as db:
            fila = db.execute('SELECT hilo FROM hilos WHERE chat=?', (chat,)).fetchone()
            if fila:
                return fila[0]
            hilo = transporte.crear(titulo)
            self.vincular(db, chat, hilo, titulo)
            return hilo

    def respuesta(self, chat, solicitud, texto, contexto, titulo, transporte):
        huella = hashlib.sha256(texto.encode('utf-8')).hexdigest()
        with self.db() as db:
            fila = db.execute('SELECT chat,huella,respuesta,imagenes FROM respuestas WHERE solicitud=?',
                              (solicitud,)).fetchone()
            if fila:
                if fila[:2] != (chat, huella):
                    raise ValueError('La solicitud ya pertenece a otro mensaje.')
                return {'respuesta': fila[2], **({'imagenes': json.loads(fila[3])} if fila[3] else {})}
        hilo = self.hilo(chat, titulo, transporte)
        referencia = contexto.get('referencia_prenda') or {}
        publicacion = referencia.get('publicacion_vendedor') or {}
        producto_id = referencia.get('producto_id')
        if (publicacion.get('estado') == 'pendiente_dispositivo'
                and contexto.get('prenda_elegida_disponible') is not False
                and isinstance(producto_id, str) and re.fullmatch(r'[0-9]{1,25}', producto_id)):
            ficha_publica = chat_ficha_publica.consultar(producto_id)
            contexto = {**contexto, 'referencia_prenda': {**referencia, 'publicacion_vendedor': ficha_publica}}
        # Si Windows se detuvo tras generar, el transporte recupera este mismo turno por solicitud.
        resultado = transporte.responder(hilo, solicitud, texto, contexto)
        respuesta = resultado['respuesta']
        if not isinstance(respuesta, str) or not respuesta.strip() or len(respuesta) > 48000:
            raise ValueError('La respuesta excede el formato del chat.')
        with self.db() as db:
            imagenes = json.dumps(resultado['imagenes'], separators=(',', ':')) if resultado.get('imagenes') else None
            db.execute('INSERT INTO respuestas(solicitud,chat,huella,respuesta,imagenes) VALUES(?,?,?,?,?)',
                       (solicitud, chat, huella, respuesta, imagenes))
        return resultado

    def por_observar(self, ahora):
        with self.db() as db:
            return db.execute('SELECT chat,hilo,titulo FROM hilos WHERE observado<=? ORDER BY observado, rowid LIMIT 1',
                              (ahora - 30,)).fetchone()

    def observado(self, chat, ahora):
        with self.db() as db:
            db.execute('UPDATE hilos SET observado=? WHERE chat=?', (ahora, chat))

    def importados(self, chat):
        with self.db() as db:
            return {fila[0] for fila in db.execute("""SELECT turno FROM importados WHERE chat=?
                    UNION SELECT turno FROM incidencias_entrega WHERE chat=? AND accion='importar' AND estado='omitido'""",
                    (chat, chat))}

    def incidencia(self, chat, accion, identificador, estado=None):
        with self.db() as db:
            if estado is not None:
                db.execute('INSERT OR REPLACE INTO incidencias_entrega VALUES(?,?,?,?)', (chat, accion, identificador, estado))
                return estado
            fila = db.execute('SELECT estado FROM incidencias_entrega WHERE chat=? AND accion=? AND turno=?',
                              (chat, accion, identificador)).fetchone()
            return fila[0] if fila else None

    def importado(self, chat, turno):
        with self.db() as db:
            db.execute('INSERT OR IGNORE INTO importados VALUES(?,?)', (chat, turno))


class NubeOcupada(RuntimeError):
    def __init__(self, status):
        self.status = status
        super().__init__('El servicio no pudo atender la operación.')


def token_windows(ruta):
    # Sólo el cliente de escritorio mantiene la bóveda. El puente usa el sobre final sin
    # recuperar, renombrar ni reemplazar archivos en mitad de una escritura de la app.
    datos = BovedaDispositivo._leer_sobre(str(ruta))
    sesion = SimpleNamespace(vault=BovedaDispositivo(None, datos))
    return ClienteNativo.token(sesion)


class Nube:
    def __init__(self, scope, ruta_boveda, http=None):
        self.scope, self.ruta_boveda = scope, ruta_boveda
        self.http = http or HttpsCorte()
        self.sesion_vista = None
        self.verificada_hasta = 0

    def enviar(self, accion, datos):
        token = token_windows(self.ruta_boveda)
        if not token:
            raise NubeOcupada(401)
        huella = hashlib.sha256(token.encode()).digest()
        if huella != self.sesion_vista or time.monotonic() >= self.verificada_hasta:
            sesion = self.http.pedir('GET', '/api/native/session', token=token)
            if sesion.status != 200 or json.loads(sesion.cuerpo).get('cache_scope') != self.scope:
                raise NubeOcupada(403)
            self.sesion_vista, self.verificada_hasta = huella, time.monotonic() + 300
        r = self.http.pedir('POST', '/api/ia/codex/' + accion, codificar(datos), token=token, scope=self.scope)
        if r.status != 200:
            if r.status in (401, 403):
                self.verificada_hasta = 0
            raise NubeOcupada(r.status)
        resultado = json.loads(r.cuerpo)
        if not isinstance(resultado, dict) or (accion != 'tomar' and resultado.get('ok') is not True):
            raise NubeOcupada(502)
        return resultado


class Puente:
    def __init__(self, config, vinculos, nube):
        self.config, self.vinculos, self.nube = config, vinculos, nube
        self.reanudar = True
        self.registrado = False

    def registrar_principal(self):
        if not self.registrado:
            self.nube.enviar('vincular', {'chat': self.config.chat_inicial, 'titulo': self.config.titulo_inicial})
            self.registrado = True

    def preparar_transporte(self, transporte):
        self.vinculos.verificar_cuenta_codex(transporte.cuenta())
        if self.config.permitir_cola_escritorio:
            transporte.permitir_cola_escritorio(self.config.hilo_inicial,
                                                self.vinculos.ruta.with_name('recibos-cola.sqlite'))

    def entregar(self, accion, datos):
        if not datos.get('imagenes'):
            return self.nube.enviar(accion, datos)
        identificador = datos.get('solicitud_id') or datos['turno_id']
        if self.vinculos.incidencia(datos['chat'], accion, identificador) != 'sin_imagenes':
            try:
                return self.nube.enviar(accion, datos)
            except NubeOcupada as error:
                if error.status not in (413, 415, 422):
                    raise
                # Si se pierde la conexión al enviar el aviso, se repetirá el mismo contenido.
                self.vinculos.incidencia(datos['chat'], accion, identificador, 'sin_imagenes')
        aviso = {k: v for k, v in datos.items() if k != 'imagenes'}
        aviso['respuesta'] = 'Codex generó la imagen, pero CUTGC no pudo adjuntarla. Puedes volver a pedirla en este chat.'
        return self.nube.enviar(accion, aviso)

    def sincronizar(self, transporte, ahora):
        fila = self.vinculos.por_observar(ahora)
        if not fila:
            return False
        chat, hilo, titulo = fila
        vistos = self.vinculos.importados(chat)
        try:
            externos = transporte.turnos_externos(hilo, vistos)
        except ValueError:
            # Un hilo archivado no impide que los demás se sigan sincronizando.
            self.vinculos.observado(chat, ahora)
            return False
        pendientes = [t for t in externos if t['turno_id'] not in vistos]
        for turno in pendientes[:20]:
            datos = {'chat': chat, 'titulo': titulo, 'turno_id': turno['turno_id']}
            if turno.get('imagenes'):
                datos['imagenes'] = turno['imagenes']
            for campo, limite in (('texto', 12000), ('respuesta', 48000)):
                original = turno[campo]
                aviso = '\n\n[El texto completo está en Codex.]'
                datos[campo] = original if len(original) <= limite else original[:limite - len(aviso)] + aviso
            if chat == self.config.chat_inicial:
                datos['principal'] = True
            try:
                self.entregar('importar', datos)
            except NubeOcupada as e:
                if e.status == 409:
                    break
                if e.status in (413, 415, 422):
                    self.vinculos.incidencia(chat, 'importar', turno['turno_id'], 'omitido')
                    continue
                raise
            self.vinculos.importado(chat, turno['turno_id'])
        self.vinculos.observado(chat, ahora)
        return bool(pendientes)

    def paso(self, transporte):
        peticion = {'reanudar': True} if self.reanudar else {}
        # Si se corta el HTTP después de reservar, recuperaremos el mismo intento.
        self.reanudar = True
        t = self.nube.enviar('tomar', peticion)['trabajo']
        self.reanudar = bool(t)
        if t is None:
            return 'sincronizado' if self.sincronizar(transporte, int(time.time())) else 'en_espera'
        clave = {k: identificador(t[k]) for k in ('chat', 'solicitud_id', 'intento')}
        try:
            resultado = self.vinculos.respuesta(clave['chat'], clave['solicitud_id'], t['texto'],
                                                t['contexto'], t['titulo'], transporte)
        except ValueError:
            # El transporte usa ValueError para rechazos definitivos. Un fallo de conexión
            # conserva el intento y vuelve a consultar su marcador dentro del hilo.
            accion, datos = 'fallar', clave
        else:
            accion, datos = 'completar', {**clave, **resultado}
        try:
            self.entregar(accion, datos)
        except NubeOcupada as e:
            if e.status != 409:
                raise
            self.reanudar = True
            return 'reconciliando_turno'
        self.reanudar = False
        return 'turno_entregado' if accion == 'completar' else 'turno_rechazado'


@contextmanager
def instancia_unica(carpeta):
    import msvcrt
    with (carpeta / 'worker.lock').open('a+b') as lock:
        if lock.seek(0, os.SEEK_END) == 0:
            lock.write(b'1')
            lock.flush()
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            yield False
        else:
            try:
                yield True
            finally:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def main():
    from .chat_transporte_codex import TransporteCodex
    parser = argparse.ArgumentParser(description='Conecta los chats de CUTGC al proyecto local de Codex.')
    raiz = Path(os.environ['LOCALAPPDATA']) / NOMBRE_TECNICO
    parser.add_argument('--config', type=Path, default=raiz / 'chat-codex' / 'config.json')
    parser.add_argument('--una-vez', action='store_true')
    args = parser.parse_args()
    config = Configuracion.cargar(args.config)
    carpeta = args.config.resolve().parent
    with instancia_unica(carpeta) as activo:
        if not activo:
            return
        puente = Puente(config, Vinculos(carpeta / 'vinculos.sqlite', config),
                        Nube(config.scope, raiz / 'secretos' / 'dispositivo_nube.dpapi'))
        espera, anterior = 3, None

        def informar(estado):
            nonlocal anterior
            if estado != anterior:
                tmp = carpeta / 'estado.tmp'
                tmp.write_text(json.dumps({'estado': estado, 'desde': int(time.time())}), encoding='utf-8')
                tmp.replace(carpeta / 'estado.json')
                anterior = estado

        informar('conectando')
        while True:
            try:
                with TransporteCodex(str(config.proyecto)) as transporte:
                    puente.preparar_transporte(transporte)
                    puente.registrar_principal()
                    while True:
                        estado = puente.paso(transporte)
                        informar(estado)
                        if args.una_vez:
                            return
                        espera = 3
                        time.sleep(5 if estado == 'en_espera' else 1)
            except Exception as e:
                # Guardar exclusivamente categorías de estado, nunca texto de errores del modelo o HTTP.
                informar('sin_sesion_o_permiso' if isinstance(e, NubeOcupada) and e.status in (401, 403)
                         else 'esperando_conexion')
                if args.una_vez:
                    raise SystemExit(1) from None
                time.sleep(espera)
                espera = min(60, espera * 2)
