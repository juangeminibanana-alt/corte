"""Validación y registro de las respuestas públicas con foto en TikTok."""
from contextlib import closing
import hashlib
import json
import re
import sqlite3

from cloud import chat_imagenes
from cloud.business_transport import _unavailable
from creatorhub.errores import ErrorDominio


MAX_FILE = 5_000_000
# Base64 del archivo más los dos identificadores firmados y las cabeceras JSON.
MAX_BODY = 6_680_000


def image_request(body):
    attempt = body['solicitud_id']
    if not isinstance(attempt, str) or not re.fullmatch(
            r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', attempt):
        raise ErrorDominio('parametros_invalidos', 'El identificador del envío no es válido.', 422)
    entry = body['imagen']
    if isinstance(entry, dict) and isinstance(entry.get('base64'), str) and len(entry['base64']) > 4 * ((MAX_FILE + 2) // 3):
        raise ErrorDominio('parametros_invalidos', 'La foto puede pesar hasta 5 MB.', 422)
    image, = chat_imagenes.validar([entry])
    short, long = sorted((image.ancho, image.alto))
    if len(image.datos) > MAX_FILE or not 360 <= short <= 1080 or long > 1920:
        raise ErrorDominio('parametros_invalidos',
                           'La foto debe medir entre 360 × 360 y 1920 × 1080 (o en vertical) y pesar hasta 5 MB.', 422)
    return attempt, image


def publish_once(database, binding, scope, attempt, video_id, parent, image, upload, publish):
    # Solo se conservan identificadores opacos y huellas. Ni las fotos, ni el texto,
    # ni las credenciales quedan en este registro. Un proceso que cae después de
    # llamar a TikTok deja una reserva persistente e impide duplicar la respuesta.
    key = hashlib.sha256(json.dumps([scope, binding, attempt]).encode()).hexdigest()
    digest = hashlib.sha256(json.dumps([video_id, parent, image.huella]).encode()).hexdigest()
    with closing(sqlite3.connect(database, timeout=5)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS envios_foto (clave TEXT PRIMARY KEY, huella TEXT NOT NULL, confirmado INTEGER NOT NULL)')

        def previous():
            row = db.execute('SELECT huella, confirmado FROM envios_foto WHERE clave = ?', (key,)).fetchone()
            if row is None:
                return False
            if row[0] != digest:
                raise ErrorDominio('solicitud_distinta', 'Este envío ya corresponde a otra respuesta.', 409)
            if not row[1]:
                raise _unavailable(True)
            return True

        if previous():
            return
        # La carga prepara la imagen en TikTok. Sólo reply/create publica el comentario.
        prepared = upload()
        with db:
            inserted = db.execute('INSERT OR IGNORE INTO envios_foto VALUES (?, ?, 0)', (key, digest)).rowcount
            if not inserted and previous():
                return
        try:
            publish(prepared)
        except ErrorDominio as exc:
            if exc.codigo != 'envio_sin_confirmar':
                with db:
                    db.execute('DELETE FROM envios_foto WHERE clave = ?', (key,))
            raise
        with db:
            db.execute('UPDATE envios_foto SET confirmado = 1 WHERE clave = ?', (key,))
