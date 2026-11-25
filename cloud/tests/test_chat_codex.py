"""Pruebas del puente con cuentas, prendas y respuestas ficticias."""
import base64
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

from cloud import chat_codex, chat_imagenes
from cloud.chat_contenido import Conversaciones
from cloud.tests import test_chat_contenido as chat
from creatorhub.errores import ErrorDominio
from creatorhub.productos_evidencia import referencia_imagen


def imagen_png(ancho=4, alto=3):
    with io.BytesIO() as buf:
        Image.new('RGB', (ancho, alto), (42, 10, 37)).save(buf, format='PNG', compress_level=0)
        datos = buf.getvalue()
    return {'mime': 'image/png', 'base64': base64.b64encode(datos).decode('ascii')}, datos


class PuenteHTTP(unittest.TestCase):
    def setUp(self):
        self.base = chat.ChatHTTP()
        self.base.setUp()
        self.addCleanup(self.base.doCleanups)
        self.windows = self.base.web.grant()
        self.enterContext(patch.dict(os.environ, CORTE_CHAT_CODEX_DEVICE=self.windows['device_id']))

    def puente(self, accion, datos=None, dispositivo=None, alcance=None):
        cabeceras = {**(self.base.scope if alcance is None else alcance),
                     'Authorization': 'Bearer ' + (dispositivo or self.windows)['token']}
        return self.base.pedir('/api/ia/codex/' + accion, {} if datos is None else datos,
                               actor=self.base.web.client, cabeceras=cabeceras)

    def test_cola_durable_y_entrega_idempotente(self):
        orden = chat.mensaje('Prepara tres tomas', producto_id='123')
        r = self.base.pedir(datos=orden)
        self.assertEqual((r.status_code, r.json['pendiente']['estado']), (202, 'procesando'))
        self.assertNotIn('intento', r.json['pendiente'])
        self.assertEqual(self.base.pedir(datos=orden).json, r.json)
        self.assertEqual(self.base.pedir(datos=chat.mensaje('Otro contenido')).status_code, 409)
        self.base.modelo.assert_not_called()
        t = self.puente('tomar').json['trabajo']
        self.assertEqual((t['chat'], t['solicitud_id'], t['titulo'], t['texto']),
                         (self.base.id, orden['solicitud_id'], orden['texto'], orden['texto']))
        self.assertEqual(t['contexto']['seleccion_parcial_de_prendas'][0]['nombre'], 'Chaqueta real de prueba')
        self.assertEqual(self.puente('tomar').json, {'trabajo': None})
        self.assertEqual(self.puente('tomar', {'reanudar': True}).json['trabajo'], t)
        self.assertEqual(self.base.pedir(datos=orden).status_code, 202)
        ids = {k: t[k] for k in ('chat','solicitud_id','intento')}
        salida = {**ids, 'respuesta': 'Abre con un primer plano del cuello.'}
        self.assertEqual(self.puente('completar', {**ids, 'respuesta':' '}).status_code, 422)
        self.assertEqual(self.puente('completar', salida).json, {'ok': True})
        self.assertEqual(self.puente('completar', salida).json, {'ok': True})
        self.assertEqual(self.puente('completar', {**ids, 'respuesta':'Otra respuesta'}).status_code, 409)
        self.assertEqual(self.puente('fallar', ids).status_code, 409)
        leido = self.base.pedir().json
        self.assertEqual((leido['revision'], len(leido['mensajes']), leido['mensajes'][1]['texto']), (1, 2, salida['respuesta']))
        self.assertEqual(self.base.pedir(datos=orden).json, leido)
        self.assertEqual(self.puente('tomar').json, {'trabajo': None})

    def test_solo_dispositivo_vinculado_y_scope_actual(self):
        self.base.pedir(datos=chat.mensaje())
        ajeno = self.base.web.grant()
        ruta = '/api/ia/codex/tomar'
        self.assertEqual(self.base.pedir(ruta, {}).status_code, 403)  # navegador del propio titular
        self.assertEqual(self.base.pedir(ruta, {}, actor=self.base.web.client).status_code, 401)
        self.assertEqual(self.puente('tomar', dispositivo=ajeno).status_code, 403)
        self.assertEqual(self.puente('tomar', alcance={}).status_code, 409)
        t = self.puente('tomar').json['trabajo']
        ids = {k: t[k] for k in ('chat','solicitud_id','intento')}
        self.assertEqual(self.puente('fallar', ids, dispositivo=ajeno).status_code, 403)
        self.base.pub.grant['open_id'] = 'creador-nuevo'
        nuevo = self.base.pub.scope()
        self.assertEqual(self.puente('tomar').status_code, 409)
        self.assertEqual(self.puente('tomar', alcance=nuevo).json, {'trabajo': None})
        self.assertEqual(self.puente('fallar', ids, alcance=nuevo).status_code, 409)
        self.assertEqual(self.base.pedir(cabeceras=nuevo).status_code, 404)

    def test_prenda_elegida_fuera_del_catalogo_entrega_su_foto_solo_al_puente(self):
        nombre = 'Conjunto de primavera ' + ('tejido de punto, ' * 16) + 'con cuello polo y manga larga'
        with self.base.hub.almacen.escritor() as db:
            db.execute("INSERT INTO vitrina(product_id,titulo,actualizado_at) VALUES('999',?,1)", (nombre,))
        ruta = Path(self.base.web.folder.name) / 'prenda-elegida.png'
        Image.new('RGB', (48, 32), (12, 196, 80)).save(ruta)
        def servir(tipo, clave, version, variante):
            if (tipo, clave) == ('g', '999-0'):
                return SimpleNamespace(status=200, archivo=ruta)
            return SimpleNamespace(status=404, archivo=None)
        imagenes = self.base.hub.imagenes.servir
        imagenes.side_effect = servir
        respuesta = self.base.pedir(datos=chat.mensaje('Un guion para esta prenda', producto_id='999'))
        self.assertEqual(respuesta.status_code, 202)
        imagenes.assert_not_called()
        self.assertEqual(self.puente('tomar', dispositivo=self.base.web.grant()).status_code, 403)
        imagenes.assert_not_called()
        trabajo = self.puente('tomar').json['trabajo']
        ref = trabajo['contexto']['referencia_prenda']
        self.assertEqual((ref['producto_id'], ref['nombre'], ref['foto']['mime']), ('999', nombre, 'image/jpeg'))
        self.assertEqual([llamada.args[:2] for llamada in imagenes.call_args_list], [('p', '999'), ('g', '999-0')])
        with Image.open(io.BytesIO(base64.b64decode(ref['foto']['base64'], validate=True))) as foto:
            self.assertEqual((foto.format, foto.size), ('JPEG', (48, 32)))
            self.assertLess(max(abs(a-b) for a,b in zip(foto.getpixel((9, 9)), (12, 196, 80))), 5)
        self.assertNotIn(ref['foto']['base64'], self.base.pedir().get_data(as_text=True))

    def test_seleccion_inexistente_no_consulta_fotos_de_otros_productos(self):
        self.base.pedir(datos=chat.mensaje('Usa mi chaqueta', producto_id='456'))
        t = self.puente('tomar').json['trabajo']['contexto']
        self.assertFalse(t['prenda_elegida_disponible'])
        self.assertEqual(t['referencia_prenda'], {'producto_id':'456', 'nombre':None, 'foto':None})
        self.base.hub.imagenes.servir.assert_not_called()

    def test_ficha_completa_con_skus_y_guia_de_la_prenda_elegida(self):
        sku = {'sku_id': 'verde-M', 'propiedades': [{'nombre': 'Color', 'valor': 'Verde'}, {'nombre': 'Talla', 'valor': 'M'}],
               'precio_centavos': 9500, 'disponible': False, 'motivo': 'ALREADY_APPLYED'}
        url = 'https://p16-oec-va.ibyteimg.com/guia-sintetica.png'
        clave = referencia_imagen('123', url, 'tabla')
        guia = {'estado': 'disponible', 'fuente': {'nombre': 'Guía del vendedor'}, 'consultado_at': 1,
                'tabla': {'columnas': ['Talla', 'Pecho'], 'filas': [['M', '102']], 'unidad': 'cm', 'imagenes': [url]}}
        with self.base.hub.almacen.escritor() as db:
            db.execute("""INSERT INTO muestra_etiquetas(product_id, skus_json, consultado_at, actualizado_at, huella)
                          VALUES('123',?,1,1,'x')""", (json.dumps([sku]),))
            db.execute("""INSERT INTO producto_evidencia(product_id,evidencia_json,rev,actualizado_at)
                          VALUES('123',?,1,1)""", (json.dumps({'tabla_tallas': guia}),))
            db.execute("""INSERT INTO imagenes(img_key,tipo,ref_id,url_origen,actualizado_at)
                          VALUES(?,'e',?,?,1)""", ('e:' + clave, clave, url))
        foto = Path(self.base.web.folder.name) / 'tallas.png'
        Image.new('RGB', (80, 24), 'white').save(foto)
        def servir(tipo, ref_id, version, tamano):
            self.assertFalse(self.base.hub._candado_mutacion._is_owned())
            if (tipo, ref_id) == ('e', clave):
                return SimpleNamespace(status=200, archivo=foto)
            return SimpleNamespace(status=404, archivo=None)
        self.base.hub.imagenes.servir.side_effect = servir
        self.base.pedir(datos=chat.mensaje('Analiza esta prenda', producto_id='123'))
        ref = self.puente('tomar').json['trabajo']['contexto']['referencia_prenda']
        self.base.publica.assert_not_called()
        self.assertEqual(ref['publicacion_vendedor'], {'estado': 'pendiente_dispositivo'})
        muestra = ref['variantes_muestra']
        self.assertEqual(muestra['opciones'], [{'nombre':'Color','valores':['Verde']}, {'nombre':'Talla','valores':['M']}])
        self.assertEqual(muestra['skus'][0]['solicitable_como_muestra'], False)
        self.assertEqual(ref['tabla_tallas']['filas'], [['M','102']])
        self.assertEqual(ref['catalogo']['precio_min_centavos'], 12345)
        self.assertIsNone(ref['foto'])
        self.assertNotIn(url, json.dumps(ref))
        self.assertNotIn('_imagenes_tabla', ref)
        with Image.open(io.BytesIO(base64.b64decode(ref['foto_tabla_tallas']['base64']))) as imagen:
            self.assertEqual(imagen.size, (80,24))

    def test_original_grande_entrega_variante_visual_de_la_misma_prenda(self):
        carpeta = Path(self.base.web.folder.name)
        original, reducida = carpeta / 'original.png', carpeta / 'md.webp'
        Image.new('1', (4001,4000)).save(original)
        Image.new('RGB', (720,720), 'white').save(reducida)
        imagenes = self.base.hub.imagenes.servir
        imagenes.side_effect = [SimpleNamespace(status=200, archivo=original), SimpleNamespace(status=200, archivo=reducida)]
        self.base.pedir(datos=chat.mensaje('Esta chaqueta', producto_id='123'))
        ref = self.puente('tomar').json['trabajo']['contexto']['referencia_prenda']
        self.assertEqual([llamada.args for llamada in imagenes.call_args_list],
                         [('p', '123', None, None), ('p', '123', None, 'md')])
        with Image.open(io.BytesIO(base64.b64decode(ref['foto']['base64'], validate=True))) as foto:
            self.assertEqual((foto.format, foto.size), ('JPEG', (720,720)))

    def test_foto_en_curso_sin_candado_no_entrega_un_intento_ya_terminado(self):
        self.base.pedir(datos=chat.mensaje('Usa mi chaqueta', producto_id='123'))
        store = self.base.web.app.extensions['chat_contenido']
        def servir(tipo, clave, version, variante):
            self.assertFalse(self.base.hub._candado_mutacion._is_owned())
            if tipo == 'p':
                with store.conexion(True) as db:
                    turno = db.execute("""SELECT t.scope,t.chat,t.solicitud_id,t.intento,c.titular FROM turnos t
                        JOIN chats c ON c.scope=t.scope AND c.id=t.chat""").fetchone()
                chat_codex.terminar(store, turno['scope'], turno['titular'], self.windows['device_id'],
                                    dict(turno), 'Respuesta recibida mientras se descargaba la foto.')
            return SimpleNamespace(status=404, archivo=None)
        self.base.hub.imagenes.servir.side_effect = servir
        self.assertEqual(self.puente('tomar').json, {'trabajo':None})
        self.assertEqual(self.base.pedir().json['revision'], 1)

    def test_imagenes_privadas_reapertura_reintentos_y_borrado(self):
        pequeña, _ = imagen_png()
        grande, original = imagen_png(400, 350)  # supera el límite habitual de 256 KiB
        self.base.pedir(datos=chat.mensaje())
        t = self.puente('tomar').json['trabajo']
        ids = {k: t[k] for k in ('chat', 'solicitud_id', 'intento')}
        salida = {**ids, 'respuesta': '', 'imagenes': [grande, pequeña]}
        self.assertEqual(self.puente('completar', salida).status_code, 200)
        leido = self.base.pedir().json
        self.assertEqual(leido['revision'], 1)
        self.assertNotIn('imagenes', leido['mensajes'][0])
        adjuntos = leido['mensajes'][1]['imagenes']
        self.assertEqual([(x['ancho'], x['alto']) for x in adjuntos], [(400, 350), (4, 3)])
        self.assertTrue(all(set(x) == {'id','mime','ancho','alto'} for x in adjuntos))
        self.assertEqual(self.puente('completar', salida).status_code, 200)
        self.assertEqual(self.puente('completar', {**salida, 'imagenes': [pequeña]}).status_code, 409)
        self.assertEqual(self.base.pedir().json, leido)
        ruta = self.base.ruta + '/imagenes/' + adjuntos[0]['id']
        token = self.base.web.grant()['token']
        leida = self.base.pedir(ruta, actor=self.base.web.client,
                               cabeceras={**self.base.scope, 'Authorization': 'Bearer ' + token})
        self.assertEqual((leida.status_code, leida.mimetype, leida.data), (200, 'image/png', original))
        self.assertIn('no-store', leida.headers['Cache-Control'])
        self.assertEqual(self.base.pedir(ruta, actor=self.base.web.client).status_code, 401)
        self.assertEqual(self.base.pedir(ruta, cabeceras={}).status_code, 409)
        self.assertEqual(self.base.pedir(ruta.replace(self.base.id, chat.nuevo())).status_code, 404)
        self.base.pub.grant['open_id'] = 'otro-creador'
        self.assertEqual(self.base.pedir(ruta, cabeceras=self.base.pub.scope()).status_code, 404)
        scope = self.base.scope['X-Corte-Cache-Scope']
        store = Conversaciones(self.base.web.folder.name)
        self.assertEqual(store.leer(scope, self.base.id), leido)
        with store.conexion() as db:
            titular = db.execute('SELECT titular FROM chats WHERE scope=?', (scope,)).fetchone()['titular']
        self.assertEqual(store.leer_imagen(scope, titular, self.base.id, adjuntos[0]['id'])['datos'], original)
        with self.assertRaises(ErrorDominio):
            store.leer_imagen(scope, 'ajeno', self.base.id, adjuntos[0]['id'])
        store.borrar_titular(titular)
        with store.conexion() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM imagenes_codex').fetchone()[0], 0)

    def test_importar_imagenes_valida_el_lote_entero_antes_de_guardar(self):
        png, _ = imagen_png()
        datos = {'chat': self.base.id, 'turno_id': 't-con-imagen', 'texto': 'Dibuja un botón',
                 'titulo': 'Detalles', 'respuesta': 'Primer plano'}
        for lote in ([png, {'mime': 'image/jpeg', 'base64': png['base64']}], [png] * 5,
                     [{'mime': 'image/png', 'base64': '???'}], None, [{'ruta': 'archivo-local'}]):
            self.assertEqual(self.puente('importar', {**datos, 'imagenes': lote}).status_code, 422)
        with patch.object(chat_imagenes, 'MAX_TOTAL', 1):
            self.assertEqual(self.puente('importar', {**datos, 'imagenes': [png]}).status_code, 422)
        self.assertEqual(self.base.pedir().status_code, 404)
        entrega = {**datos, 'imagenes': [png]}
        self.assertEqual(self.puente('importar', entrega).status_code, 200)
        antes = self.base.pedir().json
        self.assertEqual(self.puente('importar', entrega).status_code, 200)
        self.assertEqual(self.puente('importar', datos).status_code, 409)
        self.assertEqual(self.base.pedir().json, antes)

    def test_multicreador_reserva_codex_solo_para_el_titular_configurado(self):
        with patch.dict(os.environ, CORTE_MULTI_CREATOR='1', CORTE_OWNER_UID='otro-titular'):
            info = self.base.pedir('/api/ia/chats').json
            self.assertEqual((info['proveedor'], info['principal']), ('gemini', None))
            self.assertEqual(self.puente('tomar').status_code, 403)
            self.assertEqual(self.base.pedir(datos=chat.mensaje()).status_code, 200)
        with patch.dict(os.environ, CORTE_MULTI_CREATOR='1', CORTE_OWNER_UID=self.windows['owner']['uid']):
            self.assertEqual(self.base.pedir('/api/ia/chats').json['proveedor'], 'codex')
            self.assertEqual(self.base.pedir(datos=chat.mensaje(revision=1)).status_code, 202)
            self.assertEqual(self.puente('tomar').status_code, 200)
        self.assertEqual(self.base.modelo.call_count, 1)

    def test_continua_chat_existente_y_reintenta_sin_otro_proveedor(self):
        with patch.dict(os.environ, CORTE_CHAT_CODEX_DEVICE=''):
            self.base.pedir(datos=chat.mensaje('Recuerda el guion del cierre'))
        self.assertEqual(self.base.modelo.call_count, 1)
        orden = chat.mensaje('Hazlo más breve', revision=1)
        self.assertEqual(self.base.pedir(datos=orden).status_code, 202)
        t = self.puente('tomar').json['trabajo']
        self.assertEqual([m['texto'] for m in t['contexto']['historial_previo']],
                         ['Recuerda el guion del cierre','Acerca el cuello a la cámara.'])
        ids = {k: t[k] for k in ('chat','solicitud_id','intento')}
        self.assertEqual(self.puente('fallar', ids).json, {'ok': True})
        self.assertEqual(self.puente('fallar', ids).json, {'ok': True})
        self.assertEqual(self.base.pedir().json['pendiente']['estado'], 'fallido')
        with patch.dict(os.environ, CORTE_CHAT_CODEX_DEVICE=''):
            self.assertEqual(self.base.pedir(datos=orden).status_code, 202)
            self.assertEqual(self.puente('tomar').status_code, 403)
        actualizado = self.puente('tomar').json['trabajo']
        self.assertNotEqual(t['intento'], actualizado['intento'])
        self.assertEqual(self.puente('completar', {**ids, 'respuesta':'resultado antiguo'}).status_code, 409)
        self.assertEqual(self.puente('completar', {**ids, 'intento':actualizado['intento'], 'respuesta':'Listo'}).status_code, 200)
        self.base.pedir(datos=chat.mensaje('Ahora otra idea', revision=2))
        self.assertNotIn('historial_previo', self.puente('tomar').json['trabajo']['contexto'])
        self.assertEqual(self.base.modelo.call_count, 1)


    def test_importa_turno_del_escritorio_mantiene_titulo_aislamiento_y_principal(self):
        datos = {'chat': self.base.id, 'turno_id': 'externo-1', 'texto': 'Prueba el cuello',
                 'respuesta': 'Grábalo de cerca.', 'titulo': 'Creatividad de prendas', 'principal': True}
        ajeno = self.base.web.grant()
        self.assertEqual(self.puente('importar', datos, dispositivo=ajeno).status_code, 403)
        self.assertEqual(self.base.pedir('/api/ia/codex/importar', datos).status_code, 403)
        self.assertEqual(self.puente('importar', {**datos, 'tools': ['x']}).status_code, 422)
        self.assertEqual(self.puente('importar', {**datos, 'texto':'x' * 12001}).status_code, 422)
        self.assertEqual(self.puente('importar', datos).json, {'ok': True})
        self.assertEqual(self.puente('importar', {**datos, 'titulo': 'Nuevo título'}).json, {'ok': True})
        self.assertEqual(self.puente('importar', {**datos, 'texto':'otro texto'}).status_code, 409)
        lista = self.base.pedir('/api/ia/chats').json
        self.assertEqual((lista['proveedor'], lista['principal'], lista['conversaciones'][0]['titulo']),
                         ('codex', self.base.id, datos['titulo']))
        self.assertEqual(self.base.pedir().json['revision'], 1)
        self.assertEqual(self.puente('importar', {**datos, 'chat':chat.nuevo()}).status_code, 409)
        self.assertEqual(len(self.base.pedir('/api/ia/chats').json['conversaciones']), 1)
        self.base.pedir(datos=chat.mensaje('Una idea para esa chaqueta', revision=1))
        t = self.puente('tomar').json['trabajo']
        self.assertNotIn('historial_previo', t['contexto'])
        self.assertEqual(self.puente('importar', datos).status_code, 200)
        segundo = {**datos, 'turno_id': 'externo-2', 'texto': 'Otro turno de escritorio'}
        self.assertEqual(self.puente('importar', segundo).status_code, 409)
        ids = {k: t[k] for k in ('chat','solicitud_id','intento')}
        self.assertEqual(self.puente('completar', {**ids, 'respuesta': 'Primerísimo plano'}).status_code, 200)
        self.assertEqual(self.puente('importar', segundo).status_code, 200)
        self.assertEqual(self.base.pedir().json['revision'], 3)
        self.base.pub.grant['open_id'] = 'otro-creador'
        nuevo = self.base.pub.scope()
        self.assertIsNone(self.base.pedir('/api/ia/chats', cabeceras=nuevo).json['principal'])
        self.assertEqual(self.puente('importar', datos).status_code, 409)
        self.assertEqual(self.base.pedir(cabeceras=nuevo).status_code, 404)
        self.base.modelo.assert_not_called()

    def test_vincular_crea_principal_sin_generar_turnos_y_aisla_el_vinculo(self):
        datos = {'chat': self.base.id, 'titulo': 'Contenido de CUTGC'}
        self.assertEqual(self.puente('vincular', {**datos, 'titulo': ' '}).status_code, 422)
        self.assertEqual(self.puente('vincular', {**datos, 'chat': 'invalido'}).status_code, 422)
        self.assertEqual(self.puente('vincular', {**datos, 'texto': 'Bienvenida'}).status_code, 422)
        self.assertEqual(self.base.pedir('/api/ia/codex/vincular', datos).status_code, 403)
        self.assertEqual(self.puente('vincular', datos, dispositivo=self.base.web.grant()).status_code, 403)
        self.assertEqual(self.puente('vincular', datos, alcance={}).status_code, 409)
        self.assertEqual(self.puente('vincular', datos).json, {'ok':True})
        lista = self.base.pedir('/api/ia/chats').json
        self.assertEqual(lista['principal'], self.base.id)
        self.assertEqual(len(lista['conversaciones']), 1)
        vacio = self.base.pedir().json
        self.assertEqual((vacio['revision'], vacio['mensajes'], vacio['pendiente']), (0, [], None))
        self.assertEqual(self.puente('vincular', {**datos, 'titulo':'Renombrado'}).json, {'ok':True})
        self.assertEqual(self.base.pedir().json, vacio)
        otro = {**datos, 'chat':chat.nuevo()}
        self.assertEqual(self.puente('vincular', otro).status_code, 409)
        self.assertEqual(self.base.pedir('/api/ia/chats').json, lista)
        self.assertEqual(self.base.pedir(datos=chat.mensaje('Mi mensaje')).status_code, 202)
        pendiente = self.base.pedir().json
        self.assertEqual(self.puente('vincular', datos).status_code, 200)
        self.assertEqual(self.base.pedir().json, pendiente)
        self.base.pub.grant['open_id'] = 'otro-creador'
        nuevo = self.base.pub.scope()
        self.assertIsNone(self.base.pedir('/api/ia/chats', cabeceras=nuevo).json['principal'])
        self.assertEqual(self.puente('vincular', otro).status_code, 409)
        self.assertEqual(self.base.pedir(cabeceras=nuevo).status_code, 404)
        self.base.modelo.assert_not_called()

    def test_vincular_respeta_conversacion_preexistente(self):
        with patch.dict(os.environ, CORTE_CHAT_CODEX_DEVICE=''):
            anterior = self.base.pedir(datos=chat.mensaje('Mi guion guardado')).json
        datos = {'chat': self.base.id, 'titulo':'Contenido de CUTGC'}
        self.assertEqual(self.puente('vincular', datos).status_code, 200)
        self.assertEqual(self.base.pedir().json, anterior)
        self.assertEqual(self.base.pedir('/api/ia/chats').json['principal'], self.base.id)


class Recuperacion(unittest.TestCase):
    def test_importacion_y_mensaje_concurrentes_mantienen_una_revision(self):
        with tempfile.TemporaryDirectory() as carpeta, ThreadPoolExecutor(2) as pool:
            store = Conversaciones(carpeta)
            inicio = threading.Barrier(2)
            chat_id = chat.nuevo()
            datos = {'chat': chat_id, 'turno_id':'primero', 'texto':'Desde Codex', 'respuesta':'Hola', 'titulo':'Contenido'}
            def probar(accion):
                inicio.wait(timeout=10)
                try:
                    accion()
                    return 200
                except ErrorDominio as e:
                    return e.http
            reserva = pool.submit(probar, lambda: store.reservar('A', 'U', chat_id, chat.mensaje(), por_codex=True))
            externo = pool.submit(probar, lambda: chat_codex.importar(store, 'A', 'U', datos))
            self.assertEqual(sorted([reserva.result(), externo.result()]), [200,409])
            doc = store.leer('A', chat_id)
            self.assertEqual(doc['revision'] + int(doc['pendiente'] is not None), 1)

    def test_reinicio_equipo_ausente_y_cercado_del_reclamo(self):
        reloj = [1000]
        with tempfile.TemporaryDirectory() as carpeta, patch('cloud.chat_modelo.contexto', return_value={}):
            uno = Conversaciones(carpeta, lambda: reloj[0])
            dos = Conversaciones(carpeta, lambda: reloj[0])
            id_chat, orden = chat.nuevo(), chat.mensaje()
            uno.reservar('S', 'U', id_chat, orden, por_codex=True)
            reloj[0] += 86401
            self.assertEqual(dos.leer('S', id_chat)['pendiente']['estado'], 'procesando')
            self.assertIsNone(chat_codex.tomar(dos, 'S', 'otro', 'PC', None, None))
            t = chat_codex.tomar(dos, 'S', 'U', 'PC', None, None)
            ids = {k:t[k] for k in ('chat','solicitud_id','intento')}
            self.assertIsNone(chat_codex.tomar(uno, 'S', 'U', 'PC', None, None))
            reloj[0] += chat_codex.VIGENCIA_RECLAMO
            recuperado = chat_codex.tomar(uno, 'S', 'U', 'PC', None, None)
            self.assertEqual(t['solicitud_id'], recuperado['solicitud_id'])
            self.assertNotEqual(t['intento'], recuperado['intento'])
            with self.assertRaises(ErrorDominio):
                chat_codex.terminar(dos, 'S', 'U', 'PC', ids, 'respuesta tardía')
            ids['intento'] = recuperado['intento']
            with self.assertRaises(ErrorDominio):
                chat_codex.terminar(dos, 'S', 'U', 'otro PC', ids, 'respuesta ajena')
            chat_codex.terminar(dos, 'S', 'U', 'PC', ids, 'resultado definitivo')
            uno.borrar_titular('U')
            with dos.conexion() as db:
                self.assertFalse(db.execute('SELECT 1 FROM reclamos_codex').fetchone())
