import json
import unittest
from unittest.mock import patch

from creatorhub import chat_ficha_publica as ficha, productos_publicos as publica
from creatorhub.errores import ErrorDominio


PID = '501'
URL = 'https://shop.tiktok.com/mx/pdp/501'


def pagina(producto, ruta=PID):
    datos = {'loaderData': {'p': {'route_info': {'route_product_id': ruta},
        'page_config': {'components_map': [{'component_data': {'product_info': producto}}]}}}}
    return ('<script id="__MODERN_ROUTER_DATA__">' + json.dumps(datos) + '</script>').encode()


class FichaPublica(unittest.TestCase):
    def setUp(self):
        ficha._cache.clear()
        self.addCleanup(ficha._cache.clear)

    def test_ficha_del_vendedor_todos_los_colores_composicion_y_stock_sin_inferir(self):
        producto = {'product_id': PID, 'title': 'Prenda de prueba', 'seller': {'name': 'Tienda'},
            'desc_blocks': [{'text': 'Texto del vendedor'}, {'rich_text': {'template': 'Tela {{t}}',
                'arguments': {'{{t}}': {'text_attribute': {'text': 'suave'}}}}}],
            'specifications': [{'name': 'Composition', 'value': 'Lino 80%, algodón 20%'}],
            'sale_props': [{'prop_name': 'Color', 'sale_prop_values': [
                {'prop_value_id': 'r', 'prop_value': 'Rojo'}, {'prop_value_id': 'a', 'prop_value': 'Azul'}]},
                {'prop_name': 'Talla', 'sale_prop_values': [{'prop_value_id': 's', 'prop_value': 'S'}]}],
            'skus': [{'sku_id': '1', 'sale_prop_value_ids': 'r_s', 'stock': 0,
                      'price': {'sale_price_decimal': '99.99', 'currency_name': 'MXN'}},
                     {'sku_id': '2', 'sku_sale_props': [{'prop_name': 'Color', 'prop_value': 'Azul'}],
                      'status': 1}],
            'images': [{'url_list': ['https://irrelevant.invalid/secret_do_not_relay']}],
            'review': {'review_count': '0'}, 'review_info': {'reviewer_name': 'do_not_relay'}}
        with patch.object(publica, '_descargar', return_value=(pagina(producto), URL + '?tracking=test')) as lectura:
            got = ficha.consultar(PID)
        lectura.assert_called_once_with(URL, PID)
        self.assertEqual(got['estado'], 'disponible')
        self.assertEqual(got['url'], URL)
        self.assertEqual(got['especificaciones'][0]['valor'], 'Lino 80%, algodón 20%')
        self.assertEqual(got['descripcion'], 'Texto del vendedor\nTela suave')
        self.assertEqual(got['opciones_venta'][0]['valores'], ['Rojo', 'Azul'])
        self.assertEqual(got['variantes_venta'][0], {'sku_id':'1','stock_declarado':0,
            'opciones':{'Color':'Rojo','Talla':'S'}, 'precio': {'venta':'99.99','moneda':'MXN'}})
        self.assertNotIn('stock_declarado', got['variantes_venta'][1])
        self.assertEqual(got['galeria']['cantidad_imagenes'], 1)
        self.assertEqual(got['valoracion_producto']['cantidad'], 0)
        self.assertNotIn('do_not_relay', json.dumps(got))

    def test_partes_recortadas_preservan_los_totales_y_opciones_de_venta(self):
        producto = {'product_id': PID, 'sale_props': [{'prop_name': 'Color',
            'sale_prop_values': [{'prop_value': str(i)} for i in range(430)]}],
            'skus': [{'sku_id': str(i), 'stock': 3} for i in range(450)]}
        with patch.object(publica, '_descargar', return_value=(pagina(producto), URL)):
            got = ficha.consultar(PID)
        self.assertEqual(got['opciones_venta'][0]['total_valores'], 430)
        self.assertEqual(got['secciones_parciales']['variantes_venta'], {'incluidos':300, 'total':450})
        completa = ficha.consultar(PID, con_fotos=True)
        self.assertEqual(len(completa['variantes_venta']), 450)
        self.assertEqual(len(completa['opciones_venta'][0]['valores']), 430)

    def test_galeria_fotos_de_color_y_guia_en_la_ficha_sin_adjuntar_urls_al_chat(self):
        def foto(nombre):
            return {'url_list': ['https://p.tiktokcdn.com/' + nombre + '.jpg']}
        producto = {'product_id': PID, 'images': [foto('frente'), foto('frente')],
                    'size_guide': {'image': foto('guia')},
                    'sale_props': [{'prop_name': 'Color', 'sale_prop_values': [
                        {'prop_value': 'Azul', 'image': foto('azul')}]}]}
        with patch.object(publica, '_descargar', return_value=(pagina(producto), URL)) as fetch:
            self.assertNotIn('fotos', ficha.consultar(PID))
            got = ficha.consultar(PID, con_fotos=True)
            self.assertEqual([(f['tipo'], f['etiqueta']) for f in got['fotos']],
                             [('guia','Guía de tallas del vendedor'),('galeria','Foto del producto'),('variante','Azul')])
            self.assertNotIn('tiktokcdn.com', json.dumps(ficha.consultar(PID)))
            fetch.assert_called_once()

    def test_id_canonico_captcha_y_datos_ausentes(self):
        with self.assertRaises(ErrorDominio), patch.object(publica, '_descargar') as f:
            ficha.consultar('https://example.com')
        f.assert_not_called()
        for doc, estado in ((pagina({'product_id': '99'}), 'sin_datos'),
                            (pagina({'product_id': PID}, ruta='99'), 'no_disponible'),
                            (b'<title>captcha</title>', 'verificacion_requerida'),
                            (pagina({'product_id': PID, 'title': 'Solo el nombre'}), 'sin_datos')):
            ficha._cache.clear()
            with self.subTest(estado=estado), patch.object(publica, '_descargar', return_value=(doc, URL)):
                got = ficha.consultar(PID)
                self.assertEqual(got['estado'], estado)
                self.assertNotIn('especificaciones', got)

    def test_cache_por_producto_copia_independiente_y_expiracion_de_fallos(self):
        esperado = (pagina({'product_id': PID, 'specifications':[{'name':'Origen','value':'MX'}]}), URL)
        with patch.object(publica, '_descargar', side_effect=[(b'<title>captcha</title>',URL), esperado]) as leer:
            with patch.object(ficha.time, 'monotonic', return_value=100):
                rechazado = ficha.consultar(PID)
                rechazado['estado'] = 'alterado'
                self.assertEqual(ficha.consultar(PID)['estado'], 'verificacion_requerida')
            with patch.object(ficha.time, 'monotonic', return_value=100+ficha._TTL_ERROR+1):
                primero = ficha.consultar(PID)
                primero['especificaciones'].clear()
                self.assertTrue(ficha.consultar(PID)['especificaciones'])
            self.assertEqual(leer.call_count, 2)
