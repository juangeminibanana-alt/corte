"""Renovación, carga y deduplicación con dos aplicaciones Shop del mismo creador."""
import unittest
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

from cloud.tests import test_tiktok_refresh
from creatorhub.errores import ErrorDominio
from creatorhub.tiktok.carga_video import INICIAR, PARTE_MAX
from creatorhub.tiktok.cliente import API, P_ARCHIVO_VIDEO, P_REFRESH
from creatorhub.tiktok.publicaciones import POST_VIDEO, SCOPE


class DosAppsTests(unittest.TestCase):
    def setUp(self):
        base = test_tiktok_refresh.RevokedTikTokTokenTests()
        base.setUp()
        self.addCleanup(base.tearDown)
        self.hub = base.hub
        self.futuro = base.future
        self.secundaria = self.hub.conexion_publicacion
        self.grant = {**base.credentials, 'app_key': 'app-publicar', 'open_id': 'id-en-app-publicar',
                      'access_token': 'access-publicar', 'refresh_token': 'refresh-publicar', 'granted_scopes': [SCOPE],
                      'propietario': [base.credentials['app_key'], base.credentials['open_id']]}
        self.secundaria.boveda.mutar(lambda d: d.update(self.grant), cambia_credenciales=True)
        self.transporte = Mock()
        self.secundaria.cliente.transporte = self.transporte
        self.secundaria.cliente._esperar = Mock()

    def test_carga_refresca_con_rechazo_y_exito_y_no_modifica_auth_de_pedidos(self):
        def estado_pedidos():
            with self.hub.almacen.lector() as db:
                return tuple(db.execute('SELECT * FROM auth_estado WHERE id=1').fetchone())
        antes = estado_pedidos(), self.hub.boveda.leer()
        self.secundaria.boveda.mutar(lambda d: d.update(access_expira_at=1))
        self.transporte.manejar.side_effect = [
            (200, {'code': 105001, 'message': 'rechazo inicial'}),
            (200, {'code': 0, 'data': {'access_token': 'access-renovado', 'refresh_token': 'refresh-renovado',
                                       'open_id': self.grant['open_id'], 'user_type': 1, 'granted_scopes': [SCOPE],
                                       'access_token_expire_in': self.futuro, 'refresh_token_expire_in': self.futuro}}),
            (200, {'code': 0, 'data': {'video_file': {'id': 'clip-verificado'}}}),
        ]
        resultado = self.hub.carga_videos_shop.directa('prueba.mp4', b'0000ftypisom0000')
        self.assertEqual(resultado, {'file_id': 'clip-verificado'})
        llamadas = self.transporte.manejar.call_args_list
        self.assertEqual([urlsplit(c.args[1]).path for c in llamadas], [P_REFRESH, P_REFRESH, P_ARCHIVO_VIDEO])
        for c in llamadas:
            self.assertEqual(parse_qs(urlsplit(c.args[1]).query)['app_key'], ['app-publicar'])
        self.assertEqual(llamadas[-1].args[2]['x-tts-access-token'], 'access-renovado')
        self.assertEqual(self.secundaria.boveda.leer()['refresh_token'], 'refresh-renovado')
        self.assertEqual(antes, (estado_pedidos(), self.hub.boveda.leer()))
        self.hub.cliente.transporte.manejar.assert_not_called()

    def test_la_agenda_y_la_repeticion_entre_aplicaciones_comparten_reserva(self):
        self.hub.boveda.mutar(lambda d: d.update(granted_scopes=[SCOPE]))
        self.transporte.manejar.return_value = (200, {'code': 0, 'data': {'video': {'id': '777'}}})
        solicitud = {'file_id': 'clip-agendado', 'product_id': '123', 'titulo': 'Mi video',
                     'titulo_ancla': 'Abrigo', 'confirmar': True}
        agenda = self.hub.agenda_shop
        fecha = self.hub.reloj.ahora() + 500
        agenda.programar({**solicitud, 'programada_at': fecha})
        agenda.ahora = lambda: fecha + 1
        agenda.ejecutar_siguiente()
        self.assertEqual(agenda.listar()['items'][0]['video_id'], '777')
        self.secundaria.desconectar()
        self.assertEqual(self.hub.publicaciones_shop.publicar(solicitud)['video_id'], '777')
        self.hub.cliente.transporte.manejar.assert_not_called()
        self.transporte.manejar.assert_called_once()
        self.assertEqual(urlsplit(self.transporte.manejar.call_args.args[1]).path, POST_VIDEO)

    def test_una_carga_iniciada_no_se_continua_con_el_grant_de_pedidos(self):
        self.hub.boveda.mutar(lambda d: d.update(granted_scopes=[SCOPE]))
        self.transporte.manejar.return_value = (200, {'code': 0, 'data': {
            'upload_url': API + '/upload', 'upload_token': 'synthetic-upload-token'}})
        carga = self.hub.carga_videos_shop
        ident = carga.iniciar({'bytes': PARTE_MAX, 'nombre': 'archivo.mp4'})['carga_id']
        self.secundaria.desconectar()
        with self.assertRaises(ErrorDominio) as exc:
            carga.parte(ident, 1, b'')
        self.assertEqual(exc.exception.codigo, 'cuenta_cambio_sin_aplicar')
        self.hub.cliente.transporte.manejar.assert_not_called()
        self.transporte.manejar.assert_called_once()
        self.assertEqual(urlsplit(self.transporte.manejar.call_args.args[1]).path, INICIAR)
