import json
import sqlite3
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from unittest.mock import patch

from flask import Response

from cloud.tests import test_native_auth
from cloud.videos_creadores import Paginas
from creatorhub.errores import ErrorDominio


P = '1731751312222749982'
OTRO = '1732916357122458811'
SHOP, BC, ADS = '7788000000000000111', '7788000000000000222', '7788000000000000333'
VIDEO, PROPIO = '7714005428782304533', '7714001515966500116'
BASE = '/api/productos/' + P + '/videos-creadores'
CDN = 'https://p16-sign.tiktokcdn.com/portada'


def publicacion(id=VIDEO, productos=None):
    return dict(item_id=id, spu_id_list=[P] if productos is None else productos, text='Prueba de producto',
                identity_info={'display_name': 'Nombre público'}, video_info={'video_cover_url': CDN, 'video_id': 'asset'})


class VideosCreadoresTests(unittest.TestCase):
    def setUp(self):
        self.web = test_native_auth.NativeWebTests()
        self.web.setUp()
        self.addCleanup(self.web.tearDown)
        self.web.hub.boveda.leer.return_value = {'open_id': 'creator-web'}
        self.scope = self.web.owner.get('/api/cloud/session', base_url=self.web.base).json['cache_scope']
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.executescript('''CREATE TABLE cumplimientos(product_id, shop_id);
                                 CREATE TABLE colaboraciones_dirigidas(product_id, shop_id);
                                 CREATE TABLE videos_tiktok(video_id); CREATE TABLE videos(content_id);''')
        self.web.hub.almacen.lector.side_effect = lambda: nullcontext(self.db)
        auth = patch('cloud.discovery_connection.DiscoveryConnection.credentials', return_value=(ADS, 'token-sintetico'))
        self.auth = auth.start()
        self.addCleanup(auth.stop)
        api = patch('cloud.business_transport.BusinessTransport._call')
        self.tiktok = api.start()
        self.addCleanup(api.stop)
        self.tiendas = [dict(store_id=SHOP, store_authorized_bc_id=BC, is_gmv_max_available=True)]
        self.productos = [dict(store_id=SHOP, item_group_id=P)]
        self.filas = [publicacion()]
        self.paginas = 1
        self.tiktok.side_effect = self.lectura

    def lectura(self, ruta, params, *, token):
        self.assertEqual(token, self.auth.return_value[1])
        if ruta == 'gmv_max/store/list/':
            self.assertEqual(params, dict(advertiser_id=ADS))
            return {'store_list': self.tiendas}
        if ruta == 'store/product/get/':
            self.assertEqual((params['store_id'], params['bc_id']), (SHOP, BC))
            self.assertEqual(json.loads(params['filtering']), {'item_group_ids': [P]})
            return {'store_products': self.productos}
        self.assertEqual(ruta, 'gmv_max/video/get/')
        self.assertEqual((params['advertiser_id'], params['store_id'], params['store_authorized_bc_id']), (ADS, SHOP, BC))
        self.assertEqual(json.loads(params['spu_id_list']), [P])
        self.assertEqual(params['need_auth_code_video'], 'true')
        self.assertNotIn('custom_posts_eligible', params)
        return {'item_list': self.filas, 'page_info': {'page': params['page'], 'total_page': self.paginas,
                                                       'total_number': len(self.filas) + 20 * (self.paginas - 1)}}

    def get(self, ruta=BASE, cliente=None, scope=None, headers=None):
        return (cliente or self.web.owner).get(ruta, base_url=self.web.base, headers={
            'X-Corte-Cache-Scope': self.scope if scope is None else scope, **(headers or {})})

    def test_acceso_anonimo_sesion_ambigua_y_parametros(self):
        self.assertEqual(self.get(cliente=self.web.client).status_code, 401)
        self.assertEqual(self.get(scope='').status_code, 409)
        self.assertEqual(self.get(scope='0' * 64).status_code, 409)
        for ruta in (BASE.replace(P, 'abc'), BASE + '?pagina=0', BASE + '?pagina=1&pagina=2', BASE + '?otro=1'):
            self.assertEqual(self.get(ruta).status_code, 422)
        self.assertEqual(self.web.owner.head(BASE, base_url=self.web.base).status_code, 405)
        self.tiktok.assert_not_called()

    def test_consulta_nativa_id_arbitrario_producto_ajeno_y_propio(self):
        self.filas += [publicacion(), publicacion(id=PROPIO), publicacion(productos=[OTRO]),
                       publicacion(productos=[]), publicacion(id='asset_id')]
        self.db.execute('INSERT INTO videos_tiktok VALUES (?)', (PROPIO,))
        bearer = self.web.grant()['token']
        r = self.get(cliente=self.web.client, headers={'Authorization': 'Bearer ' + bearer})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json, {'estado': 'disponible', 'total': 1, 'pagina': 1, 'hay_mas': False, 'videos': [{
            'id': VIDEO, 'autor': 'Nombre público', 'descripcion': 'Prueba de producto',
            'portada': BASE + '/' + VIDEO + '/portada?pagina=1', 'url': 'https://www.tiktok.com/player/v1/' + VIDEO,
            'vistas': None}]})
        self.assertIn('no-store', r.headers['Cache-Control'])
        self.assertNotIn('token-sintetico', r.text)
        self.assertEqual(self.get().json, r.json)
        self.assertEqual(self.tiktok.call_count, 3)
        self.paginas = 3
        self.assertEqual(self.get(BASE + '?pagina=2').json['total'], None)
        self.assertTrue(self.get(BASE + '?pagina=2').json['hay_mas'])

    def test_producto_sin_tienda_o_sin_acceso_no_afirma_cero(self):
        self.tiendas = []
        self.assertEqual(self.get().json['estado'], 'falta_tienda')
        self.assertIsNone(self.get().json['total'])
        self.tiktok.assert_called_once()
        self.auth.return_value = (ADS, 'nuevo-token')
        self.tiendas = [dict(store_id=SHOP, store_authorized_bc_id=BC, is_gmv_max_available=True)]
        self.productos = [dict(store_id=SHOP, item_group_id=OTRO), dict(store_id='1', item_group_id=P)]
        self.assertEqual(self.get().json['estado'], 'no_disponible')
        self.assertFalse(any(c.args[0] == 'gmv_max/video/get/' for c in self.tiktok.call_args_list))
        self.auth.return_value = (ADS, 'otro-token')
        self.db.execute('INSERT INTO cumplimientos VALUES (?,?)', (P, '123'))
        self.assertEqual(self.get().json['estado'], 'falta_tienda')

    def test_muestra_me_da_la_tienda_exacta_sin_permiso_de_catalogo(self):
        self.db.execute('INSERT INTO cumplimientos VALUES (?,?)', (P, SHOP))
        self.filas = []
        self.assertEqual(self.get().json, dict(estado='disponible', total=0, pagina=1, hay_mas=False, videos=[]))
        self.assertEqual(self.tiktok.call_count, 2)

    def test_separar_permiso_conexion_y_error_temporal(self):
        for codigo, estado in (('conexion_tendencias_pendiente', 'conectar_business'),
                               ('reautorizar_tiktok', 'conectar_business'), ('anunciante_pendiente', 'conectar_business')):
            self.auth.side_effect = ErrorDominio(codigo, 'sintético', 409)
            self.assertEqual(self.get().json['estado'], estado)
        self.tiktok.assert_not_called()
        self.auth.side_effect = None
        self.tiktok.side_effect = ErrorDominio('sin_permiso_tiktok', 'sintético', 403)
        self.assertEqual(self.get().json['estado'], 'sin_permiso')
        self.tiktok.side_effect = ErrorDominio('limite', 'límite', 429)
        self.assertEqual(self.get().status_code, 429)
        self.tiktok.side_effect = None
        self.tiktok.return_value = {}
        self.assertEqual(self.get().status_code, 502)

    def test_portada_aislada_sin_acceso_externo_arbitrario(self):
        enlace = self.get().json['videos'][0]['portada']
        with patch('cloud.videos_creadores.image_response', return_value=Response(b'jpeg', mimetype='image/jpeg')) as img:
            self.assertEqual(self.get(enlace).mimetype, 'image/jpeg')
            self.assertEqual(self.get(enlace, scope='').status_code, 409)
            self.assertEqual(self.get(enlace, cliente=self.web.client).status_code, 401)
            self.assertEqual(self.get(enlace.replace('pagina=1', 'pagina=2')).status_code, 404)
            self.auth.return_value = (ADS, 'otra-credencial')
            self.assertEqual(self.get(enlace).status_code, 404)
            img.assert_called_once_with(CDN)
        self.filas[0]['video_info']['video_cover_url'] = 'https://otro.example/' + VIDEO
        self.assertIsNone(self.get().json['videos'][0]['portada'])
        self.web.hub.boveda.leer.return_value = {'open_id': 'creador-distinto'}
        self.assertEqual(self.get(enlace).status_code, 409)

    def test_no_devuelve_si_cambia_cuenta_al_consultar(self):
        def cambio(ruta, params, *, token):
            resultado = self.lectura(ruta, params, token=token)
            if ruta == 'gmv_max/video/get/':
                self.web.hub.boveda.leer.return_value = {'open_id': 'cambio'}
            return resultado
        self.tiktok.side_effect = cambio
        self.assertEqual(self.get().status_code, 409)

    def test_memoria_duplicados_en_vuelo_y_caducidad(self):
        memoria = Paginas()
        iniciada, terminar = threading.Event(), threading.Event()
        def carga():
            iniciada.set()
            self.assertTrue(terminar.wait(3))
            return dict(videos=[])
        with patch('cloud.videos_creadores.monotonic', return_value=10) as reloj, ThreadPoolExecutor(2) as pool:
            a = pool.submit(memoria.leer, ('cuenta', P), carga)
            self.assertTrue(iniciada.wait(3))
            b = pool.submit(memoria.leer, ('cuenta', P), lambda: self.fail('Consulta duplicada'))
            terminar.set()
            self.assertEqual(a.result(), b.result())
            reloj.return_value = 105
            self.assertEqual(memoria.leer(('cuenta', P), lambda: 'nuevo'), 'nuevo')
