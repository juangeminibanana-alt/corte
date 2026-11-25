"""Comprobación de operador en la microVM de ensayo. No ofrece una ruta HTTP."""
from __future__ import annotations

import argparse
import json
import os
import time
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

from google.auth.exceptions import RefreshError

from . import identidad
from .storage import MOUNT, require_drive


def _directory():
    if (os.environ.get('CUTGC_ENSAYO_ACCESO') != '1' or os.environ.get('CUTGC_WIF_PRODUCCION', '0') != '0'
            or os.environ.get('CUTGC_ENSAYO_FRIO', '0') != '0'
            or not identidad.enabled() or os.environ.get('CORTE_DATA_DIR') != str(MOUNT)):
        raise ValueError('Se requiere el Drive del ensayo.')
    from cloud.ensayo_acceso import directorio_sesiones
    require_drive(MOUNT)
    return directorio_sesiones(MOUNT)


def _client_credential(*, verify=True):
    import firebase_admin
    from creatorhub import guiones_vertex

    from cloud.firebase_service import credencial_admin
    from cloud.push_service import credencial_fcm

    project = os.environ.get('CORTE_FIREBASE_PROJECT_ID', '')
    config = os.environ.get('CORTE_FIREBASE_WEB_CONFIG')
    if project != identidad.PROJECT or (config and json.loads(config).get('projectId') != project):
        raise ValueError('Proyecto Firebase distinto del autorizado.')
    app = firebase_admin.initialize_app(credencial_admin(project), {'projectId': project}, name='cutgc-comprobacion')
    try:
        admin = app.credential.get_credential()
        if (admin is not identidad.credential(project) or credencial_fcm(SimpleNamespace(app=app)) is not admin
                or guiones_vertex._credenciales() is not admin):
            raise ValueError('Los tres clientes requieren la misma identidad del runtime.')
        if verify:
            admin.refresh(None)
        return admin
    finally:
        firebase_admin.delete_app(app)


def _reserve(directory: Path) -> bool:
    marker = directory / 'google-servicios-v1.reservado'
    try:
        fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        return False
    with os.fdopen(fd, 'wb') as stream:
        stream.write(b'1\n')
        stream.flush()
        os.fsync(stream.fileno())
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return True


def _post(session, cred, url, payload, valid):
    headers = {'Accept': 'application/json'}
    # El RPC usa la misma instancia que los clientes reales. Después de un fallo no se reenvía.
    try:
        cred.before_request(None, 'POST', url, headers)
    except Exception:  # noqa: BLE001 — El proveedor puede incluir la credencial en la excepción.
        return {'intentado': False, 'http': None, 'valido': False}
    status = None
    try:
        with session.post(url, headers=headers, json=payload, timeout=(3, 18),
                          allow_redirects=False, stream=True) as response:
            status = response.status_code
            if status != 200:
                return {'intentado': True, 'http': status, 'valido': False}
            body = bytearray()
            for part in response.iter_content(4096):
                body.extend(part)
                if len(body) > 32768:
                    return {'intentado': True, 'http': status, 'valido': False}
            return {'intentado': True, 'http': status, 'valido': valid(json.loads(body))}
    except Exception:  # noqa: BLE001 — El transporte puede incluir cabeceras o el cuerpo recibido.
        # Tras un timeout Google podría haber recibido la operación. Conservamos la reserva.
        return {'intentado': True, 'http': status, 'valido': False}


def _validate_fcm(value):
    return isinstance(value, dict) and isinstance(value.get('name'), str) and value['name'].startswith(
        f'projects/{identidad.PROJECT}/messages/')


def _validate_vertex(value):
    candidates = value.get('candidates') if isinstance(value, dict) else None
    return (isinstance(candidates, list) and len(candidates) == 1 and isinstance(candidates[0], dict)
            and candidates[0].get('finishReason') == 'STOP'
            and any(isinstance(p, dict) and isinstance(p.get('text'), str) and p['text'].strip() and not p.get('thought')
                    for p in candidates[0].get('content', {}).get('parts', [])))


def _services(cred):
    import requests
    from creatorhub.guiones_vertex import MODELO

    project = identidad.PROJECT
    fcm_url = f'https://fcm.googleapis.com/v1/projects/{project}/messages:send'
    vertex_url = (f'https://aiplatform.googleapis.com/v1/projects/{project}/locations/global/'
                  f'publishers/google/models/{MODELO}:generateContent')
    fcm_body = {'validate_only': True, 'message': {'topic': 'cutgc-ensayo-runtime',
                                                  'data': {'tipo': 'validacion-sintetica'}}}
    vertex_body = {'contents': [{'role': 'user', 'parts': [{'text': 'Devuelve sólo la palabra ENSAYO.'}]}],
                   'generationConfig': {'candidateCount': 1, 'maxOutputTokens': 64,
                                        'thinkingConfig': {'thinkingLevel': 'MINIMAL'}}}
    with requests.Session() as session:
        session.trust_env = False
        session.mount('https://', requests.adapters.HTTPAdapter(max_retries=0))
        fcm = _post(session, cred, fcm_url, fcm_body, _validate_fcm)
        vertex = (_post(session, cred, vertex_url, vertex_body, _validate_vertex) if fcm['intentado']
                  else {'intentado': False, 'http': None, 'valido': False})
        return {'fcm': fcm, 'vertex': vertex}


def _utc(value):
    # google-auth mantiene la expiración en UTC sin tzinfo.
    return value.replace(tzinfo=UTC).isoformat() if value is not None else None


def _renewed(credential, seconds):
    end = time.monotonic() + seconds
    first_token = first_expiry = second_expiry = None
    failures = interruptions = 0
    unavailable = False
    first_seen = second_seen = None
    while time.monotonic() < end:
        try:
            # AccesoDelegado valida el principal mediante Google al aceptar un token nuevo.
            # Un RefreshError invalida el token del objeto. No se usa para enviar ninguna petición.
            credential.refresh(None)
        except RefreshError:
            failures += 1
            if not unavailable:
                interruptions += 1
            unavailable = True
        else:
            unavailable = False
            if time.monotonic() > end:
                break
            if first_token is None:
                first_token, first_expiry = credential.token, credential.expiry
                first_seen = datetime.now(UTC).isoformat()
            elif credential.token != first_token and credential.expiry > first_expiry:
                second_expiry = credential.expiry
                second_seen = datetime.now(UTC).isoformat()
                break
        remaining = end - time.monotonic()
        if remaining > 0:
            time.sleep(min(remaining, 1))
    renewed = second_expiry is not None
    observed = int(first_token is not None) + int(renewed)
    return {'renovada': renewed, 'pid': os.getpid(), 'emisiones_confirmadas': observed,
            'primera_utc': first_seen, 'segunda_utc': second_seen, 'vence_primera': _utc(first_expiry),
            'vence_segunda': _utc(second_expiry), 'fallos_refresco': failures, 'interrupciones': interruptions}


def check(services: bool, wait_seconds: int = 0):
    if not 0 <= wait_seconds <= 660 or (services and wait_seconds):
        raise ValueError('La comprobación de renovación se hace sólo en preflight, hasta 660 segundos.')
    directory = _directory()
    credential = _client_credential(verify=not wait_seconds)
    result = {'modo': 'servicios' if services else 'preflight', 'identidad_verificada': True,
              'credencial_compartida': True, 'reserva_preexistente': False, 'ok': True}
    if wait_seconds:
        result.update(_renewed(credential, wait_seconds))
        result['ok'] = result['renovada']
        result['identidad_verificada'] = result['emisiones_confirmadas'] > 0
    result['vence_utc'] = _utc(credential.expiry)
    if services:
        if not _reserve(directory):
            return {**result, 'reserva_preexistente': True, 'ok': False}
        result.update(_services(credential))
        result['ok'] = result['fcm']['valido'] and result['vertex']['valido']
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--servicios', action='store_true', help='Reservar el único intento FCM/Vertex del ensayo.')
    modes.add_argument('--preflight', action='store_true', help='Verificar sólo la identidad. Es el modo predeterminado.')
    modes.add_argument('--esperar-renovacion', type=int, metavar='SEGUNDOS',
                       help='Mantener el mismo proceso hasta que Google confirme una segunda emisión, sin FCM ni Vertex.')
    args = parser.parse_args()
    if args.esperar_renovacion is not None and not 1 <= args.esperar_renovacion <= 660:
        parser.error('El plazo de renovación debe estar entre 1 y 660 segundos.')
    try:
        result = check(args.servicios, args.esperar_renovacion or 0)
    except Exception:  # noqa: BLE001 — La CLI sólo expone el resultado saneado del operador.
        result = {'ok': False, 'error': 'comprobacion_incompleta'}
    print(json.dumps(result, separators=(',', ':')), flush=True)
    return 0 if result['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
