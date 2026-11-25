"""Vinculación de la aplicación de publicación con la cuenta de pedidos de CUTGC."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from typing import Any, Callable, Mapping
from urllib.parse import urlencode, urlsplit

from ..auth import URL_AUTORIZAR, VIGENCIA_STATE_S
from ..boveda import BovedaDpapi
from ..errores import ErrorApi, ErrorDominio
from ..importador_legado import _RE_APP_KEY, _RE_SECRETO
from ..interfaces import Almacen, Boveda, ClienteTikTok, ContextoSync, Json
from .cliente import ClienteTikTokReal, P_PERFIL
from .conexion import estado_conexion, scopes_de
from .publicaciones import SCOPE


def _huella(texto: str) -> str:
    return hashlib.sha256(texto.encode('utf-8')).hexdigest()


def _revision(grant: Mapping[str, Any]) -> list:
    return [grant.get('app_key'), grant.get('open_id'), grant.get('epoca_credenciales', 0)]


def _cuenta_cambio() -> ErrorDominio:
    return ErrorDominio('cuenta_cambio_sin_aplicar', 'Cambió la cuenta de pedidos. Vuelve a vincular la publicación.', 409)


def _retorno_vencido() -> ErrorDominio:
    return ErrorDominio('retorno_vencido', 'Venció el plazo de 10 minutos. Vuelve a Ajustes para revisar '
                        'la conexión y generar un enlace nuevo si hace falta.', 410)


def _usuario(perfil: Mapping[str, Any]) -> str:
    usuario = perfil.get('username')
    if not isinstance(usuario, str) or not re.fullmatch(r'@?[A-Za-z0-9._]{1,64}', usuario):
        raise ErrorDominio('perfil_no_verificado', 'TikTok no devolvió el nombre de usuario del perfil de creador.', 422)
    return usuario.removeprefix('@')


class ClientePublicacion(ClienteTikTokReal):
    """La renovación de este cliente escribe exclusivamente el estado de su propia bóveda."""

    def _actualizar_estado(self, calcular, forzar_publicar=False) -> None:
        previo = self.boveda.leer().get('auth_publicacion', {})
        campos = calcular(previo)
        estado = {**previo, **{k: campos[k] for k in ('estado', 'refresh_aviso') if k in campos}}
        if estado != previo:
            self.boveda.mutar(lambda d: d.update(auth_publicacion=estado))

    def _legado_reciente(self) -> bool:
        return False

    def _encolar_error(self, path, http, codigo, mensaje, request_id, intento, decision) -> None:
        # Los errores de autorización pueden repetir el código de un solo uso en texto libre.
        super()._encolar_error(path, http, codigo, 'TikTok rechazó la solicitud de publicación.',
                               None, intento, decision)

    def conexion_actual(self) -> Json:
        grant = self.boveda.leer()
        return {'estado': estado_conexion(grant, grant.get('auth_publicacion'), self.ahora())}

    def con_boveda_temporal(self, boveda: Boveda) -> ClientePublicacion:
        return ClientePublicacion(boveda, self.transporte, self.reloj, self.almacen, self.bus)


class ConexionPublicacion:
    def __init__(self, boveda: Boveda, cliente_publicacion: ClientePublicacion, boveda_principal: Boveda,
                 cliente_principal: ClienteTikTok, conexion_principal: Callable[[], Json],
                 cuenta_principal: Callable[[], Json | None], almacen: Almacen, redirect_uri: str) -> None:
        self.boveda = boveda
        self.cliente = cliente_publicacion
        self.boveda_principal = boveda_principal
        self.cliente_principal = cliente_principal
        self.conexion_principal = conexion_principal
        self.cuenta_principal = cuenta_principal
        self.almacen = almacen
        self.redirect_uri = redirect_uri

    def secretos_vivos(self) -> tuple[str, ...]:
        grant = self.boveda.leer()
        candidato = (grant.get('pendiente') or {}).get('grant', {})
        return (*self.boveda.secretos_vivos(), *(candidato[k] for k in ('access_token', 'refresh_token') if k in candidato))

    def purgar(self) -> None:
        ahora = self.cliente.ahora()
        campos = ('intento', 'pendiente', 'recibo')
        def vencido(d, campo):
            return campo in d and d[campo]['expira_at'] <= ahora
        actual = self.boveda.leer()
        if any(vencido(actual, campo) for campo in campos):
            def retirar(d):
                for campo in campos:
                    if vencido(d, campo):
                        del d[campo]
            self.boveda.mutar(retirar)

    def _principal(self) -> Mapping[str, Any]:
        grant = self.boveda_principal.leer()
        if (self.conexion_principal().get('estado') != 'conectada' or not grant.get('open_id')
                or type(grant.get('user_type')) is not int or grant['user_type'] != 1):
            raise ErrorDominio('sin_credenciales', 'Conecta primero la cuenta de creador que usas para tus pedidos.', 409)
        return grant

    def _disponible(self, d: Mapping[str, Any], principal: Mapping[str, Any]) -> bool:
        return bool(principal.get('open_id') and d.get('propietario') == _revision(principal)[:2]
                    and SCOPE in scopes_de(d)
                    and estado_conexion(d, d.get('auth_publicacion'), self.cliente.ahora()) == 'conectada')

    def grant_para(self, principal: Mapping[str, Any]) -> Mapping[str, Any] | None:
        grant = self.boveda.leer()
        return grant if self._disponible(grant, principal) else None

    def estado(self) -> Json:
        principal = self.boveda_principal.leer()
        d = self.boveda.leer()
        p = d.get('pendiente')
        if p and (p['expira_at'] <= self.cliente.ahora() or p['principal'] != _revision(principal)):
            p = None
        vinculada = bool(principal.get('open_id') and d.get('propietario') == _revision(principal)[:2])
        cuenta = self.cuenta_principal() or {}
        return {'configurada': bool(d.get('app_key') and d.get('app_secret')), 'vinculada': vinculada,
                'scope_concedido': self._disponible(d, principal), 'redirect_uri': self.redirect_uri,
                'usuario_principal': p['usuario_principal'] if p else cuenta.get('username') or (
                    d.get('usuario_principal') if vinculada else None),
                'usuario_publicacion': d.get('usuario_publicacion') if vinculada else None,
                'pendiente': {k: p[k] for k in ('id', 'usuario_principal', 'usuario_publicacion')} if p else None}

    def configurar(self, app_key: str, app_secret: str) -> None:
        principal = self._principal()
        if not isinstance(app_key, str) or not _RE_APP_KEY.fullmatch(app_key):
            raise ErrorDominio('app_key_invalida', 'Revisa el App Key de la aplicación de publicación.', 422)
        if not isinstance(app_secret, str) or not _RE_SECRETO.fullmatch(app_secret):
            raise ErrorDominio('app_secret_invalido', 'Revisa el App Secret de la aplicación de publicación.', 422)
        if app_key == principal.get('app_key'):
            raise ErrorDominio('app_key_en_uso', 'Usa el App Key de la segunda aplicación de TikTok Shop.', 409)
        actual = self.boveda.leer()
        if (app_key, app_secret) == (actual.get('app_key'), actual.get('app_secret')):
            return
        if actual.get('access_token'):
            raise ErrorDominio('app_key_en_uso', 'Desconecta la aplicación de publicación antes de cambiar sus claves.', 409)

        def poner(d):
            d.clear()
            d.update(app_key=app_key, app_secret=app_secret)
        self.boveda.mutar(poner, cambia_credenciales=True)

    def autorizar(self, solicitante: str, *, desde_web: bool) -> Json:
        principal = self._principal()
        app = self.boveda.leer()
        if not app.get('app_key') or not app.get('app_secret') or app['app_key'] == principal.get('app_key'):
            raise ErrorDominio('sin_credenciales', 'Configura las claves de la segunda aplicación de TikTok Shop.', 409)
        if urlsplit(self.redirect_uri).scheme != 'https':
            raise ErrorDominio('https_requerido', 'Abre CUTGC en su dirección HTTPS para conectar TikTok Shop.', 409)
        state = secrets.token_urlsafe(32)
        expira = self.cliente.ahora() + VIGENCIA_STATE_S
        def preparar(d):
            d.pop('pendiente', None)
            d.pop('canje', None)
            d.pop('recibo', None)
            d['intento'] = {'huella': _huella(state), 'expira_at': expira, 'principal': _revision(principal),
                            'solicitante': solicitante, 'desde_web': desde_web}
        self.boveda.mutar(preparar)
        return {'url': URL_AUTORIZAR + '?' + urlencode({'app_key': app['app_key'], 'state': state}), 'expira_at': expira}

    def permite_retorno_web(self, state: str) -> bool:
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}', state):
            return False
        d = self.boveda.leer()
        return any(r and r.get('desde_web') and r.get('solicitante') and r['expira_at'] > self.cliente.ahora()
                   and hmac.compare_digest(r['huella'], _huella(state)) for r in (d.get('intento'), d.get('recibo')))

    def _tokens(self, datos: Json) -> Json:
        if type(datos.get('user_type')) is not int or datos['user_type'] != 1:
            raise ErrorDominio('no_es_creador', 'Autoriza la cuenta de creador que usas en TikTok Shop.', 422)
        if SCOPE not in scopes_de(datos):
            raise ErrorDominio('sin_permiso_tiktok', 'TikTok no concedió el permiso para publicar videos.', 403)
        if (not all(isinstance(datos.get(k), str) and datos[k] for k in ('access_token', 'refresh_token', 'open_id'))
                or not all(type(datos.get(k)) is int and datos[k] > self.cliente.ahora()
                           for k in ('access_token_expire_in', 'refresh_token_expire_in'))):
            raise ErrorDominio('tiktok_no_disponible', 'TikTok no devolvió una autorización vigente.', 502)
        return {**{k: datos[k] for k in ('access_token', 'refresh_token', 'open_id', 'user_type')},
                'access_expira_at': datos['access_token_expire_in'], 'refresh_expira_at': datos['refresh_token_expire_in'],
                'granted_scopes': scopes_de(datos), 'origen': 'oauth'}

    def callback(self, code: str, state: str, solicitante_actual: str | None) -> str | None:
        principal = self._principal()
        canje = _huella(state)
        def mismo_solicitante(registro):
            if solicitante_actual is None:
                return bool(registro.get('desde_web') and registro.get('solicitante'))
            return registro.get('solicitante') == solicitante_actual

        # Una recarga sólo lee el recibo del retorno ya verificado, sin renovar plazos ni tocar tokens.
        d = self.boveda.leer()
        recibo = d.get('recibo')
        if (recibo and hmac.compare_digest(recibo['huella'], canje)
                and hmac.compare_digest(recibo['codigo_sha256'], _huella(code))):
            if recibo['principal'] != _revision(principal) or not mismo_solicitante(recibo):
                raise _cuenta_cambio()
            if recibo['expira_at'] <= self.cliente.ahora():
                raise _retorno_vencido()
            return 'pendiente' if d.get('pendiente') else 'confirmada'

        credenciales: dict[str, str] = {}
        origen: dict[str, Any] = {}
        def consumir(d):
            intento = d.pop('intento', None)
            if not intento or not hmac.compare_digest(intento['huella'], canje):
                raise ErrorDominio('state_invalido', 'Este enlace ya no está disponible. En Ajustes, revisa si hay '
                                   'una cuenta por confirmar. Si no aparece, genera un enlace nuevo.', 400)
            if intento['principal'] != _revision(principal) or not mismo_solicitante(intento):
                raise _cuenta_cambio()
            if intento['expira_at'] <= self.cliente.ahora():
                raise _retorno_vencido()
            origen.update(solicitante=intento['solicitante'], desde_web=intento['desde_web'])
            d['canje'] = canje
            credenciales.update(app_key=d['app_key'], app_secret=d['app_secret'])
        self.boveda.mutar(consumir)
        temporal = BovedaDpapi(None, datos=credenciales)
        candidato = self.cliente.con_boveda_temporal(temporal)
        try:
            datos = self._tokens(candidato.canjear_codigo(code))
            temporal.mutar(lambda d: d.update(datos), cambia_credenciales=True)
            ctx = ContextoSync(None, principal['open_id'], principal.get('epoca_credenciales', 0), self.almacen.epoca())
            usuario = _usuario(self.cliente_principal.llamar('GET', P_PERFIL, ctx=ctx))
            otro = _usuario(candidato.llamar('GET', P_PERFIL))
        except ErrorApi as exc:
            raise ErrorDominio('perfil_no_verificado', 'TikTok no pudo verificar las dos cuentas de creador.', 502) from exc
        if usuario.lower() != otro.lower():
            raise ErrorDominio('cuenta_distinta', 'Los perfiles de TikTok tienen nombres de usuario distintos. '
                               'Autoriza la misma cuenta de creador que usas para los pedidos.', 409)
        if _revision(self._principal()) != _revision(principal):
            raise _cuenta_cambio()
        comprobado = temporal.leer()
        if SCOPE not in scopes_de(comprobado):
            raise ErrorDominio('sin_permiso_tiktok', 'TikTok no concedió el permiso para publicar videos.', 403)
        pendiente = {'id': secrets.token_urlsafe(24), 'principal': _revision(principal), 'solicitante': origen['solicitante'],
                     'usuario_principal': usuario, 'usuario_publicacion': otro,
                     'expira_at': self.cliente.ahora() + VIGENCIA_STATE_S, 'grant': {k: comprobado[k] for k in datos}}
        def finalizar(d):
            if d.pop('canje', None) != canje:
                raise ErrorDominio('state_invalido', 'La conexión cambió durante la autorización. Vuelve a iniciarla.', 409)
            d['pendiente'] = pendiente
            d['recibo'] = {**origen, 'huella': canje, 'codigo_sha256': _huella(code), 'principal': pendiente['principal'],
                           'expira_at': pendiente['expira_at']}
        self.boveda.mutar(finalizar)

    def confirmar(self, identificador: str, solicitante: str) -> None:
        principal = self._principal()
        def activar(d):
            p = d.get('pendiente')
            if (not p or not isinstance(identificador, str) or not identificador.isascii()
                    or not hmac.compare_digest(p['id'], identificador) or p['expira_at'] <= self.cliente.ahora()):
                raise ErrorDominio('confirmacion_invalida', 'Vuelve a autorizar la conexión para confirmarla.', 409)
            if p['principal'] != _revision(principal) or p.get('solicitante') != solicitante:
                raise _cuenta_cambio()
            d.pop('pendiente')
            d.pop('auth_publicacion', None)
            d.update(p['grant'], propietario=p['principal'][:2], usuario_principal=p['usuario_principal'],
                     usuario_publicacion=p['usuario_publicacion'])
        self.boveda.mutar(activar, cambia_credenciales=True)

    def desconectar(self) -> None:
        def quitar(d):
            claves = {k: d[k] for k in ('app_key', 'app_secret') if k in d}
            d.clear()
            d.update(claves)
        self.boveda.mutar(quitar, cambia_credenciales=True)
