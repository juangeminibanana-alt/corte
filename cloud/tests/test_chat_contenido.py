"""Las conversaciones usan cuentas y respuestas sintéticas; ninguna prueba llama a TikTok o a Vertex."""
from pathlib import Path
import json
import os
import tempfile
import time
import unittest
import uuid
from unittest.mock import patch

from cloud import chat_modelo
from cloud.chat_contenido import Conversaciones
from cloud.tests import test_rutas_publicaciones
from creatorhub.errores import ErrorDominio


def nuevo():
    return str(uuid.uuid4())


def mensaje(texto='Dame un gancho distinto', revision=0, **datos):
    return dict(solicitud_id=nuevo(), texto=texto, revision=revision, **datos)


class ChatHTTP(unittest.TestCase):
    def setUp(self):
        self.pub = test_rutas_publicaciones.RutasPublicacionesTests()
        self.pub.setUp()
        self.addCleanup(self.pub.doCleanups)
        self.web, self.hub = self.pub.web, self.pub.hub
        self.hub.almacen = self.hub.publicaciones_shop._almacen
        self.hub.reloj.ahora.return_value = int(time.time())
        self.scope = self.pub.scope()
        self.id = nuevo()
        self.ruta = '/api/ia/chats/' + self.id
        self.modelo = self.enterContext(patch('cloud.chat_modelo.responder', return_value='Acerca el cuello a la cámara.'))
        self.publica = self.enterContext(patch('creatorhub.chat_ficha_publica.consultar', return_value={'estado':'sin_datos'}))
        with self.hub.almacen.escritor() as db:
            db.execute("""INSERT INTO productos(product_id,titulo,moneda,precio_min_centavos,con_inventario,actualizado_at)
                          VALUES('123','Chaqueta real de prueba','MXN',12345,1,?)""", (int(time.time()),))

    def pedir(self, ruta=None, datos=None, *, actor=None, cabeceras=None):
        return (actor or self.web.owner).open(ruta or self.ruta, base_url=self.web.base,
            method='POST' if datos is not None else 'GET', json=datos,
            headers={**self.web.headers, **(self.scope if cabeceras is None else cabeceras)})

    def test_dos_turnos_historial_reintentos_y_app_nativa(self):
        primero = mensaje(producto_id='123')
        r = self.pedir(datos=primero)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.json['revision'], 1)
        self.assertEqual([m['rol'] for m in r.json['mensajes']], ['usuario', 'asistente'])
        self.assertEqual(self.pedir(datos=primero).json, r.json)
        self.assertEqual(self.modelo.call_count, 1)
        self.assertEqual(self.pedir(datos={**primero, 'texto':'otra cosa'}).status_code, 409)
        self.assertEqual(self.pedir(datos=mensaje(revision=0)).status_code, 409)
        self.assertEqual(self.pedir('/api/ia/chats').json['conversaciones'][0]['titulo'], primero['texto'])
        token = self.web.grant()['token']
        siguiente = self.pedir(datos=mensaje('Ahora háblame de su precio', revision=1, producto_id=None), actor=self.web.client,
                               cabeceras={**self.scope, 'Authorization': 'Bearer ' + token})
        self.assertEqual(siguiente.status_code, 200, siguiente.get_data(as_text=True))
        doc, ctx = self.modelo.call_args.args
        self.assertEqual(doc['mensajes'][-1]['texto'], 'Acerca el cuello a la cámara.')
        self.assertEqual(ctx['seleccion_parcial_de_prendas'][0]['precio_lista_minimo_MXN'], '123.45')
        self.assertFalse(ctx['seleccion_parcial_de_prendas'][0]['elegida_por_creador'])
        self.assertEqual(self.pedir().json['revision'], 2)
        self.assertIn('no-store', self.pedir().headers['Cache-Control'])
        self.assertEqual(Conversaciones(self.web.folder.name).leer(self.scope['X-Corte-Cache-Scope'], self.id), siguiente.json)

    def test_quitar_prenda_en_consulta_general_desactiva_seleccion(self):
        self.assertEqual(self.pedir(datos=mensaje('Sugiere un gancho', producto_id='123')).status_code, 200)
        _, ctx = self.modelo.call_args.args
        self.assertTrue(ctx['seleccion_parcial_de_prendas'][0]['elegida_por_creador'])
        self.assertEqual(self.pedir(datos=mensaje('Pasemos a los horarios', revision=1, producto_id=None)).status_code, 200)
        doc, ctx = self.modelo.call_args.args
        self.assertNotIn('seleccion_parcial_de_prendas', ctx)
        self.assertNotIn('referencia_prenda', ctx)
        self.assertEqual(doc['mensajes'][0]['producto_id'], '123')
        self.assertIsNone(doc['pendiente']['producto_id'])

    def test_vertex_recibe_los_datos_del_vendedor_con_scope_y_sin_candados(self):
        def consultar(pid):
            self.assertEqual(pid, '123')
            self.assertFalse(self.hub._candado_mutacion._is_owned())
            return {'estado':'disponible','descripcion':'Punto con trenza','especificaciones':[
                {'nombre':'Material','valor':'65% algodón y 35% poliéster'}]}
        self.publica.side_effect = consultar
        self.assertEqual(self.pedir(datos=mensaje('Analiza los materiales', producto_id='123')).status_code, 200)
        _, ctx = self.modelo.call_args.args
        self.assertEqual(ctx['referencia_prenda']['publicacion_vendedor']['especificaciones'][0]['valor'], '65% algodón y 35% poliéster')
        self.assertEqual(self.pedir(datos=mensaje('Consulta otra prenda', revision=1, producto_id='999')).status_code, 200)
        self.publica.assert_called_once_with('123')
        self.assertNotIn('publicacion_vendedor', self.modelo.call_args.args[1]['referencia_prenda'])

    def test_sesion_aislamiento_lectura_y_edicion(self):
        self.assertEqual(self.pedir(datos=mensaje()).status_code, 200)
        self.assertEqual(self.pedir(actor=self.web.client).status_code, 401)
        self.assertEqual(self.pedir(cabeceras={}).status_code, 409)
        self.pub.grant['open_id'] = 'segundo-creador'
        segundo = self.pub.scope()
        self.assertEqual(self.pedir().status_code, 409)
        self.assertEqual(self.pedir(cabeceras=segundo).status_code, 404)
        self.assertEqual(self.pedir('/api/ia/chats', cabeceras=segundo).json['conversaciones'], [])
        self.assertEqual(self.pedir(datos=mensaje(revision=1), cabeceras=segundo).status_code, 404)

    def test_fallo_del_proveedor_se_recupera_con_un_solo_turno(self):
        op = mensaje()
        self.modelo.side_effect = ErrorDominio('ia_no_disponible', 'Reintenta.', 503)
        self.assertEqual(self.pedir(datos=op).status_code, 503)
        pendiente = self.pedir().json
        self.assertEqual(pendiente['pendiente']['estado'], 'fallido')
        self.assertEqual((pendiente['mensajes'], pendiente['revision']), ([], 0))
        self.modelo.side_effect = None
        reintento = self.pedir(datos=op).json
        self.assertEqual(len(reintento['mensajes']), 2)
        self.assertIsNone(reintento['pendiente'])

    def test_precios_y_agregados_solo_cuando_corresponde(self):
        ahora = int(time.time())
        with self.hub.almacen.escritor() as db:
            db.execute("INSERT INTO ordenes(order_id,creada_at,estado,huella,actualizado_at) VALUES('dato-privado',?,'SETTLED','ok',?)",
                       (ahora-300, ahora))
            db.execute("""INSERT INTO orden_lineas(order_id,linea_n,product_id,producto_nombre,cantidad,moneda,com_estimada_centavos,com_real_centavos)
                          VALUES('dato-privado',1,'123','Chaqueta real de prueba',1,'MXN',800,650)""")
        self.assertEqual(self.pedir(datos=mensaje('Un gancho para mi chaqueta')).status_code, 200)
        _, ctx = self.modelo.call_args.args
        self.assertNotIn('comision_liquidada_MXN', ctx['seleccion_parcial_de_prendas'][0])
        self.assertEqual(self.pedir(datos=mensaje('¿Cuántos pedidos tiene esa chaqueta?', revision=1)).status_code, 200)
        _, ctx = self.modelo.call_args.args
        ficha = ctx['seleccion_parcial_de_prendas'][0]
        self.assertEqual((ficha['pedidos_pagados'], ficha['comision_estimada_MXN'], ficha['comision_liquidada_MXN']), (1,'8.00','6.50'))
        self.assertNotIn('dato-privado', json.dumps(ctx))
        self.assertNotIn('product_id', json.dumps(ctx))

    def test_plan_real_reciente_guiones_con_orden_y_aislamiento(self):
        gui = {'gancho':'¿Abierta o cerrada?', 'tomas':['Abre el cierre'], 'texto':'Edición guardada', 'descripcion':'Para cámara'}
        store = self.web.app.extensions['ia_planes']
        store.crear(self.scope['X-Corte-Cache-Scope'],
                    {'solicitud_id':nuevo(), 'objetivo':'ventas', 'minutos':60},
                    lambda *a, **k: {'objetivo':'ventas', 'propuestas':[{'nombre':'Camisa','guion':gui},{'nombre':'Chaqueta','guion':gui}]})
        self.assertEqual(self.pedir(datos=mensaje('Sigamos con el guion 2 del último plan')).status_code, 200)
        _, ctx = self.modelo.call_args.args
        g = ctx['planes_recientes'][0]['guiones'][1]
        self.assertEqual((g['numero'],g['prenda'],g['texto']), (2,'Chaqueta','Edición guardada'))
        self.assertNotIn('id', g)


class ChatAlmacen(unittest.TestCase):
    def test_lease_reinicio_cercado_y_borrado_por_titular(self):
        with tempfile.TemporaryDirectory() as folder:
            reloj = [1000]
            uno = Conversaciones(Path(folder), lambda: reloj[0])
            dos = Conversaciones(Path(folder), lambda: reloj[0])
            chat, op = nuevo(), mensaje()
            _, inicio = uno.reservar('A','dueno',chat,op)
            with self.assertRaises(ErrorDominio) as err:
                dos.reservar('A','dueno',chat,op)
            self.assertEqual(err.exception.codigo, 'en_proceso')
            with self.assertRaises(ErrorDominio):
                dos.reservar('A','dueno',chat,mensaje())
            reloj[0] += 65
            self.assertEqual(dos.leer('A',chat)['pendiente']['estado'], 'fallido')
            _, nuevo_intento = dos.reservar('A','dueno',chat,op)
            with self.assertRaises(ErrorDominio):
                uno.completar('A',chat,op['solicitud_id'],inicio,'tardío')
            uno.fallar('A',op['solicitud_id'],inicio)
            self.assertEqual(dos.completar('A',chat,op['solicitud_id'],nuevo_intento,'correcto')['revision'], 1)
            dos.reservar('B','otro',chat,mensaje())
            uno.borrar_titular('dueno')
            self.assertEqual(dos.listar('A',None)['conversaciones'], [])
            self.assertEqual(len(dos.listar('B',None)['conversaciones']), 1)

    def test_quota_paginacion_y_reintento_exitoso_sin_doble_coste(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Conversaciones(folder)
            for i in range(32):
                op, chat = mensaje('Conversación '+str(i)), nuevo()
                _, ticket = store.reservar('A','dueno',chat,op)
                store.completar('A',chat,op['solicitud_id'],ticket,'listo')
            uno = store.listar('A',None)
            dos = store.listar('A',uno['siguiente'])
            self.assertEqual([len(uno['conversaciones']), len(dos['conversaciones'])], [30,2])
            with patch('cloud.chat_contenido.CUOTA_24H', 30):
                self.assertIsNone(store.reservar('A','dueno',chat,op)[1])
                with self.assertRaises(ErrorDominio) as err:
                    store.reservar('A','dueno',nuevo(),mensaje())
                self.assertEqual(err.exception.http, 429)

    def test_payload_vertex_roles_y_respuesta_inesperada(self):
        doc = {'mensajes':[{'rol':'usuario','texto':'Referencia a la chaqueta'}, {'rol':'asistente','texto':'¿Con cierre?'}],
               'pendiente':{'texto':'Sí, adelante'}}
        with patch.dict(os.environ, CORTE_IA_VERTEX_PROJECT='proyecto-ficticio'), patch.object(chat_modelo.guiones_vertex, '_generar') as invocar:
            invocar.return_value = {'candidates':[{'content':{'parts':[{'text':'interno','thought':True},{'text':'Dos opciones.'}]}, 'finishReason':'STOP'}]}
            self.assertEqual(chat_modelo.responder(doc,{}), 'Dos opciones.')
            _, req = invocar.call_args.args
            self.assertEqual([m['role'] for m in req['contents']], ['user','model','user'])
            self.assertNotIn('tools',req)
            invocar.return_value = {'candidates':[]}
            with self.assertRaises(ErrorDominio) as error:
                chat_modelo.responder(doc,{})
            self.assertEqual(error.exception.http,503)

    def test_vertex_separa_la_foto_de_referencia_del_texto_solo_en_el_turno_actual(self):
        doc = {'mensajes':[{'rol':'usuario','texto':'Idea anterior'}, {'rol':'asistente','texto':'Sí.'}],
               'pendiente':{'texto':'Ahora sobre esta prenda'}}
        ref = {'producto_id':'456', 'nombre':'Camisa seleccionada', 'foto':{'mime':'image/jpeg', 'base64':'YWJj'}}
        datos = {'referencia_prenda':ref}
        partes = chat_modelo.peticion(doc, datos)['contents']
        self.assertEqual(partes[-1]['parts'][0], {'inlineData':{'mimeType':'image/jpeg', 'data':'YWJj'}})
        self.assertNotIn('YWJj', json.dumps(partes[:-1] + partes[-1]['parts'][1:]))
        self.assertNotIn('456', json.dumps(partes))
        self.assertIn('Camisa seleccionada', partes[-1]['parts'][1]['text'])
        self.assertIn('foto_adjunta": true', partes[-1]['parts'][1]['text'])
        sin_foto = chat_modelo.peticion(doc, {'referencia_prenda':{**ref, 'foto':None}})
        self.assertNotIn('inlineData', json.dumps(sin_foto))
        self.assertIn('foto_adjunta": false', sin_foto['contents'][-1]['parts'][0]['text'])
        ref['foto_tabla_tallas'] = {'mime':'image/jpeg', 'base64':'Z3VpYQ=='}
        recibidas = chat_modelo.peticion(doc, datos)['contents'][-1]['parts']
        self.assertEqual([p['inlineData']['data'] for p in recibidas if 'inlineData' in p], ['Z3VpYQ==', 'YWJj'])
        self.assertNotIn('Z3VpYQ==', json.dumps([p for p in recibidas if 'text' in p]))
