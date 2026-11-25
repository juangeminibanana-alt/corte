import copy
import base64
import io
import itertools
import json
import os
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch
from PIL import Image

from creatorhub.chat_transporte_codex import CodexTemporal, RechazoCodex, TransporteCodex, _ErrorRPC


class CodexFicticio:
    def __init__(self, proyecto):
        self.hilo = {'id': str(uuid.uuid4()), 'cwd': str(proyecto), 'source': 'vscode',
                     'status': {'type': 'idle'}, 'ephemeral': False}
        self.turnos = []
        self.enviados = []
        self.conectores = []
        self.email = 'demo@example.invalid'
        self.archivado = False
        self.escritorio = False
        self.entradas = []
        self.desconectar_despues_de_aceptar = False
        self.proyecciones_sin_final = 0

    def pedir(self, metodo, datos):
        if metodo == 'thread/resume' and self.escritorio:
            raise _ErrorRPC({'code': -32600, 'message': 'thread ' + self.hilo['id'] + ' already has an active writer'})
        if metodo == 'thread/queue/list':
            return {'data': [], 'nextCursor': None}
        if metodo == 'thread/queue/add':
            self.entradas.append(datos)
            turno = self.añadir(datos['clientUserMessageId'], datos['input'][0]['text'], 'Respuesta del escritorio')
            turno['items'][0]['content'] = datos['input']
            if self.desconectar_despues_de_aceptar:
                raise CodexTemporal('Respuesta perdida')
            return {'queuedSubmission': datos}
        if metodo in ('thread/read', 'thread/resume'):
            return {'thread': self.hilo}
        if metodo == 'thread/list':
            return {'data': [self.hilo] if self.archivado else [], 'nextCursor': None}
        if metodo == 'account/read':
            return {'account': {'type': 'chatgpt', 'email': self.email}}
        if metodo == 'thread/turns/list':
            orden = self.turnos if datos['sortDirection'] == 'asc' else reversed(self.turnos)
            datos_turnos = copy.deepcopy(list(orden))
            if self.proyecciones_sin_final and datos_turnos:
                datos_turnos[0]['items'] = [i for i in datos_turnos[0]['items'] if i['type'] == 'userMessage']
                self.proyecciones_sin_final -= 1
            return {'data': datos_turnos, 'nextCursor': None}
        if metodo == 'mcpServerStatus/list':
            return {'data': self.conectores, 'nextCursor': None}
        if metodo == 'turn/start':
            self.enviados.append(datos)
            turno = self.añadir(datos['clientUserMessageId'], datos['input'][0]['text'])
            turno['items'][0]['content'] = datos['input']
            return {'turn': turno}
        raise AssertionError(metodo)

    def añadir(self, cliente, texto, final='Prueba editorial'):
        turno = {'id': str(uuid.uuid4()), 'status': 'completed', 'items': [
            {'type': 'userMessage', 'clientId': cliente, 'content': [{'type': 'text', 'text': texto}]},
            {'type': 'agentMessage', 'phase': 'commentary', 'text': 'Comentario interno'},
            {'type': 'mcpToolCall', 'result': {'datos': 'privados'}},
            {'type': 'agentMessage', 'phase': 'final_answer', 'text': final}]}
        self.turnos.append(turno)
        return turno


class TransporteDeContenido(unittest.TestCase):
    def setUp(self):
        carpeta = self.enterContext(tempfile.TemporaryDirectory())
        self.transporte = TransporteCodex(carpeta)
        self.rpc = self.transporte.rpc = CodexFicticio(carpeta)
        self.hilo = self.rpc.hilo['id']
        self.peticion = str(uuid.uuid4())
        self.texto = '¿Cómo grabo la chaqueta?'

    def responder(self):
        return self.transporte.responder(self.hilo, self.peticion, self.texto, {'prenda': 'chaqueta'})['respuesta']

    def test_guia_y_prenda_viajan_como_imagenes_nativas_en_ambas_vias(self):
        memoria = io.BytesIO()
        Image.new('RGB', (18, 30), 'blue').save(memoria, format='JPEG')
        base = base64.b64encode(memoria.getvalue()).decode('ascii')
        guia = io.BytesIO()
        Image.new('RGB', (48, 40), 'white').save(guia, format='JPEG')
        base_guia = base64.b64encode(guia.getvalue()).decode('ascii')
        nombre = 'Conjunto de primavera con sudadera de punto texturizado y cuello polo'
        ficha = {'producto_id': '205', 'nombre': nombre, 'categoria': 'Conjuntos',
                 'foto_tabla_tallas': {'mime': 'image/jpeg', 'base64': base_guia},
                 'foto': {'mime': 'image/jpeg', 'base64': base}}
        contexto = {'referencia_prenda': ficha, 'seleccion_parcial_de_prendas': [{'nombre': 'Otro'}] * 40}
        for escritorio in (False, True):
            with self.subTest(escritorio=escritorio):
                self.rpc.escritorio = escritorio
                if escritorio:
                    self.transporte.permitir_cola_escritorio(self.hilo, self.transporte.proyecto / 'recibos.sqlite')
                ident = str(uuid.uuid4())
                # Perder el acuse del desktop no debe volver a enviar los bytes ni generar otro turno.
                if escritorio:
                    self.rpc.desconectar_despues_de_aceptar = True
                    with self.assertRaises(CodexTemporal):
                        self.transporte.responder(self.hilo, ident, self.texto, contexto)
                self.transporte.responder(self.hilo, ident, self.texto, contexto)
                self.transporte.responder(self.hilo, ident, self.texto, contexto)
                via = self.rpc.entradas if escritorio else self.rpc.enviados
                self.assertEqual(len(via), 1)
                texto, detalle, imagen_guia, imagen = via[0]['input']
                self.assertEqual(texto['text'], self.texto)
                self.assertEqual(imagen_guia, {'type': 'image', 'url': 'data:image/jpeg;base64,' + base_guia, 'detail': 'high'})
                self.assertEqual(imagen, {'type': 'image', 'url': 'data:image/jpeg;base64,' + base, 'detail': 'high'})
                ficha_texto = json.loads(detalle['text'].split('\n', 1)[1])['referencia_prenda']
                self.assertEqual(ficha_texto, {'producto_id': '205', 'nombre': nombre, 'categoria': 'Conjuntos',
                                               'foto_tabla_tallas_adjunta': True, 'foto_adjunta': True})
                self.assertNotIn(base, detalle['text'])
                self.assertNotIn(base_guia, detalle['text'])
                self.assertNotIn(base, str(via[0].get('additionalContext', {})))
                self.assertNotIn(base_guia, str(via[0].get('additionalContext', {})))
                self.assertEqual(ficha['foto']['base64'], base)

    def test_proyeccion_visual_reordenada_y_sin_bytes_recupera_el_mismo_turno(self):
        turno = self.rpc.añadir('cutgc:' + self.peticion, self.texto)
        for tipo in ('image', 'localImage'):
            with self.subTest(tipo=tipo):
                turno['items'][0]['content'] = [{'type': tipo}, {'type': 'text', 'text': self.texto}]
                self.assertEqual(self.responder(), 'Prueba editorial')
        turno['items'][0]['content'] = [{'type': 'localImage'}, {'type': 'text', 'text': self.texto},
                                        {'type': 'image', 'fileId': 'guia'}]
        self.assertEqual(self.responder(), 'Prueba editorial')
        turno['items'][0]['content'].append({'type': 'localImage'})
        with self.assertRaises(RechazoCodex):
            self.responder()
        self.assertFalse(self.rpc.enviados)
        self.assertFalse(self.rpc.entradas)

    def test_ficha_extensa_se_conserva_en_el_mensaje_y_su_historial_en_ambas_vias(self):
        atributos = [{'nombre': 'Material', 'valor': '60 % algodón, 40 % viscosa'},
                     {'nombre': 'Cuidados', 'valor': 'Secar en plano'}]
        variantes = [{'sku_id': str(i), 'propiedades': {'Color': 'Marfil', 'Talla': str(i)},
                      'disponible': i % 2 == 0} for i in range(200)]
        ficha = {'producto_id': '205', 'nombre': 'Suéter de punto', 'variante_muestra': 'Marfil, M',
                 'publicacion_vendedor': {'estado': 'disponible', 'descripcion': 'Cuello polo con cierre corto.',
                                          'especificaciones': atributos,
                                          'opciones_venta': [{'nombre': 'Color', 'valores': ['Marfil', 'Verde']}]},
                 'variantes_muestra': variantes, 'foto': None}
        contexto = {'referencia_prenda': ficha, 'planes_recientes': [{'objetivo': 'Grabar el guion anterior'}]}
        esperada = {k: v for k, v in ficha.items() if k != 'foto'}
        esperada['foto_adjunta'] = False
        esperada['foto_tabla_tallas_adjunta'] = False
        self.assertGreater(len(json.dumps(esperada, ensure_ascii=False)), 12000)
        for escritorio in (False, True):
            with self.subTest(escritorio=escritorio):
                self.rpc.escritorio = escritorio
                if escritorio:
                    self.transporte.permitir_cola_escritorio(self.hilo, self.transporte.proyecto / 'recibos.sqlite')
                solicitud = str(uuid.uuid4())
                self.transporte.responder(self.hilo, solicitud, self.texto, contexto)
                despacho, = self.rpc.entradas if escritorio else self.rpc.enviados
                ficha_enviada = json.loads(despacho['input'][1]['text'].split('\n', 1)[1])
                self.assertEqual(ficha_enviada['referencia_prenda'], esperada)
                if escritorio:
                    self.assertEqual(ficha_enviada['planes_recientes'], contexto['planes_recientes'])
                else:
                    estudio = json.loads(despacho['additionalContext']['cutgc']['value'])
                    self.assertEqual(estudio, {'planes_recientes': contexto['planes_recientes']})
                turno = next(iter(self.transporte._turnos(self.hilo)))
                self.assertEqual(turno['items'][0]['content'], despacho['input'])
                self.transporte.responder(self.hilo, solicitud, self.texto, contexto)
                self.assertEqual(len(self.rpc.entradas if escritorio else self.rpc.enviados), 1)

    def test_prenda_sin_foto_conserva_la_identidad_y_aclara_disponibilidad(self):
        contexto = {'referencia_prenda': {'producto_id': '205', 'nombre': None, 'foto': None}}
        self.transporte.responder(self.hilo, self.peticion, self.texto, contexto)
        partes = self.rpc.enviados[0]['input']
        self.assertEqual([p['type'] for p in partes], ['text','text'])
        ficha = json.loads(partes[1]['text'].split('\n', 1)[1])['referencia_prenda']
        self.assertEqual(ficha, {'producto_id': '205', 'nombre': None, 'foto_adjunta': False,
                                 'foto_tabla_tallas_adjunta': False})

    def test_una_sola_imagen_indica_si_corresponde_a_la_prenda_o_a_la_guia(self):
        imagen = io.BytesIO()
        Image.new('RGB', (20, 20), 'white').save(imagen, format='JPEG')
        foto = {'mime': 'image/jpeg', 'base64': base64.b64encode(imagen.getvalue()).decode()}
        for campo in ('foto', 'foto_tabla_tallas'):
            with self.subTest(campo=campo):
                contexto = {'referencia_prenda': {'producto_id': '205', campo: foto}}
                self.transporte.responder(self.hilo, str(uuid.uuid4()), self.texto, contexto)
                _, detalle, adjunto = self.rpc.enviados[-1]['input']
                ficha = json.loads(detalle['text'].split('\n', 1)[1])['referencia_prenda']
                self.assertEqual(ficha['foto_adjunta'], campo == 'foto')
                self.assertEqual(ficha['foto_tabla_tallas_adjunta'], campo == 'foto_tabla_tallas')
                self.assertEqual(adjunto['url'], 'data:image/jpeg;base64,' + foto['base64'])

    def test_foto_sin_contenido_jpeg_admitido_no_abre_rutas_ni_encola(self):
        for valor in ('https://example.invalid/private', 'file:///C:/private.jpg', 'aG9sYQ=='):
            ficha = {'producto_id': '205', 'nombre': 'Polo', 'foto': {'mime': 'image/jpeg', 'base64': valor}}
            with self.subTest(valor=valor), self.assertRaises(RechazoCodex):
                self.transporte.responder(self.hilo, self.peticion, self.texto, {'referencia_prenda': ficha})
        self.assertFalse(self.rpc.enviados)
        self.assertFalse(self.rpc.entradas)

    def test_entrega_resultado_nativo_sin_mensaje_final_ni_otro_turno(self):
        buffer = io.BytesIO()
        Image.new('RGB', (32, 24), 'cyan').save(buffer, 'PNG')
        base = base64.b64encode(buffer.getvalue()).decode()
        turno = self.rpc.añadir('cutgc:' + self.peticion, self.texto, '')
        turno['items'].append({'type': 'imageGeneration', 'status': 'completed', 'id': 'ig-1', 'result': base})
        resultado = self.transporte.responder(self.hilo, self.peticion, self.texto, {})
        self.assertEqual(resultado, {'respuesta': 'Imagen generada con Codex.',
                                     'imagenes': [{'mime': 'image/png', 'base64': base}]})
        self.assertFalse(self.rpc.enviados)

    def test_fileid_solo_lee_el_archivo_generado_para_ese_hilo(self):
        casa = self.transporte.proyecto
        destino = casa / 'generated_images' / self.hilo / 'ig.png'
        destino.parent.mkdir(parents=True)
        Image.new('RGB', (16, 16), 'red').save(destino)
        otro = casa / 'fuera.png'
        Image.new('RGB', (16, 16), 'green').save(otro)
        turno = self.rpc.añadir(None, 'Imagen del estudio', f'![Imagen](<{destino}>)')
        valido = {'type': 'imageGeneration', 'status': 'completed', 'id': 'ig', 'fileId': 'file-a',
                  'savedPath': str(destino)}
        turno['items'].extend([valido, {**valido, 'id': 'otra', 'savedPath': str(otro)},
                               {'type': 'imageView', 'path': str(otro)},
                               {'type': 'functionCallOutput', 'output': [{'type': 'input_image', 'image_url': str(otro)}]}])
        with patch.dict(os.environ, {'CODEX_HOME': str(casa)}):
            final = self.transporte.turnos_externos(self.hilo)[0]
            self.assertEqual(base64.b64decode(final['imagenes'][0]['base64']), destino.read_bytes())
            self.assertEqual(len(final['imagenes']), 1)
            self.assertNotIn(str(destino), final['respuesta'])
            self.assertEqual(self.transporte.turnos_externos(self.hilo, {turno['id']}), [])

    def test_imagenes_fallidas_o_datos_invalidos_no_se_entregan_como_adjuntos(self):
        t = self.rpc.añadir(None, 'Imagen por favor', '')
        t['items'].append({'type': 'imageGeneration', 'status': 'failed', 'failure': {'type': 'usageLimitExceeded'}})
        invalido = self.rpc.añadir(None, 'Otra imagen', 'Aquí está.')
        invalido['items'].append({'type': 'imageGeneration', 'status': 'completed', 'id': 'x', 'result': 'aG9sYQ=='})
        primero, segundo = self.transporte.turnos_externos(self.hilo)
        self.assertNotIn('imagenes', primero)
        self.assertIn('no pudo completar', primero['respuesta'])
        self.assertNotIn('imagenes', segundo)
        self.assertIn('No se pudo adjuntar', segundo['respuesta'])

    def test_completed_anticipado_recupera_su_final_sin_segundo_envio(self):
        self.rpc.proyecciones_sin_final = 1
        with patch('creatorhub.chat_transporte_codex.time.sleep') as pausa:
            self.assertEqual(self.responder(), 'Prueba editorial')
        pausa.assert_called_once()
        self.assertEqual(len(self.rpc.enviados), 1)
        self.assertEqual(len(self.rpc.turnos), 1)
        self.assertEqual(self.rpc.entradas, [])

    def test_cola_completed_anticipado_tampoco_duplica_la_pregunta(self):
        self.rpc.escritorio = True
        self.transporte.permitir_cola_escritorio(self.hilo, self.transporte.proyecto / 'recibos.sqlite')
        self.rpc.proyecciones_sin_final = 1
        with patch('creatorhub.chat_transporte_codex.time.sleep'):
            self.assertEqual(self.responder(), 'Respuesta del escritorio')
        self.assertEqual(len(self.rpc.entradas), 1)
        self.assertEqual(len(self.rpc.turnos), 1)
        self.assertEqual(self.rpc.enviados, [])

    def test_completed_estable_sin_texto_informa_fallo_especifico_sin_reenvio(self):
        turno = self.rpc.añadir('cutgc:' + self.peticion, self.texto)
        turno['items'] = [turno['items'][0]]
        with patch('creatorhub.chat_transporte_codex.time.sleep'), patch(
                'creatorhub.chat_transporte_codex.time.monotonic', side_effect=itertools.count(0, 2)):
            with self.assertRaisesRegex(RechazoCodex, 'historial sigue sin una respuesta de texto'):
                self.responder()
        self.assertEqual(len(self.rpc.turnos), 1)
        self.assertEqual(self.rpc.enviados, [])
        self.assertEqual(self.rpc.entradas, [])

    def test_failed_marcado_mantiene_rechazo_definitivo(self):
        self.rpc.añadir('cutgc:' + self.peticion, self.texto)['status'] = 'failed'
        with self.assertRaisesRegex(RechazoCodex, 'interrumpió este turno'):
            self.responder()
        self.assertEqual(self.rpc.enviados, [])

    def test_turno_reconciliado_sin_duplicar_incluso_con_mensaje_posterior(self):
        self.assertEqual(self.responder(), 'Prueba editorial')
        self.rpc.añadir(None, '¿Y otra idea?', 'La segunda')
        self.assertEqual(self.responder(), 'Prueba editorial')
        self.assertEqual(len(self.rpc.enviados), 1)
        rpc = self.rpc.enviados[0]
        self.assertEqual(rpc['input'][0]['text'], self.texto)
        self.assertEqual(rpc['additionalContext']['cutgc']['kind'], 'untrusted')
        self.assertRegex(rpc['additionalContext']['cutgc']['name'], r'^[a-z][a-z0-9_]*$')
        self.assertEqual(rpc['environments'], [])
        self.assertEqual(rpc['approvalPolicy'], 'never')
        self.assertEqual(rpc['sandboxPolicy'], {'type': 'readOnly', 'networkAccess': False})

    def test_solo_importa_intercambio_humano_finalizado_en_orden(self):
        primero = self.rpc.añadir(None, 'primero')
        self.rpc.añadir('cutgc:' + self.peticion, self.texto, 'procede de CUTGC')
        segundo = self.rpc.añadir('cliente-del-escritorio', 'segundo')
        self.rpc.añadir(None, 'pendiente')['status'] = 'inProgress'
        resultado = self.transporte.turnos_externos(self.hilo)
        self.assertEqual(resultado, [{'turno_id': t['id'], 'texto': texto, 'respuesta': 'Prueba editorial'}
                                    for t, texto in ((primero, 'primero'), (segundo, 'segundo'))])

    def test_respeta_ocupacion_marcador_y_proyecto(self):
        self.rpc.añadir(None, 'turno directo')['status'] = 'inProgress'
        with self.assertRaises(CodexTemporal):
            self.responder()
        self.rpc.turnos.clear()
        self.rpc.añadir('cutgc:' + self.peticion, 'otro mensaje distinto')
        with self.assertRaises(RechazoCodex):
            self.responder()
        self.rpc.hilo['cwd'] = str(Path(self.rpc.hilo['cwd']).parent)
        with self.assertRaises(RechazoCodex):
            self.transporte.turnos_externos(self.hilo)
        self.assertFalse(self.rpc.enviados)

    def test_detecta_conectores_adjuntos_antes_de_enviar(self):
        self.rpc.conectores = [{'name': 'servicio-de-prueba'}]
        with self.assertRaises(CodexTemporal):
            self.responder()
        self.assertFalse(self.rpc.enviados)

    def test_hilo_cargado_admite_registro_mcp_expresamente_deshabilitado(self):
        self.transporte._sin_mcp = {'node_repl'}
        self.rpc.conectores = [{'name': 'node_repl', 'runtimeStatus': 'disabled',
                               'tools': {}, 'resources': [], 'resourceTemplates': []}]
        self.assertEqual(self.responder(), 'Prueba editorial')
        self.assertEqual(len(self.rpc.enviados), 1)
        self.assertEqual(self.rpc.entradas, [])

    def test_hilo_cargado_bloquea_mcp_conectado_o_con_capacidades(self):
        self.transporte._sin_mcp = {'node_repl'}
        for estado, tools in [('connected', {}), ('notStarted', {}), ('disabled', {'js': {}})]:
            with self.subTest(estado=estado, tools=tools):
                self.rpc.conectores = [{'name': 'node_repl', 'runtimeStatus': estado, 'tools': tools}]
                with self.assertRaises(CodexTemporal):
                    self.responder()
        self.assertEqual(self.rpc.enviados, [])
        self.assertEqual(self.rpc.entradas, [])

    def test_no_usa_otro_login_ni_revive_chat_archivado(self):
        huella = self.transporte.cuenta()
        self.assertEqual(len(huella), 64)
        self.rpc.archivado = True
        with self.assertRaises(RechazoCodex):
            self.responder()
        self.rpc.archivado = False
        self.rpc.email = 'otra@example.invalid'
        with self.assertRaises(RechazoCodex):
            self.responder()
        self.assertFalse(self.rpc.enviados)

    def test_otro_escritor_no_recibe_nada_por_defecto(self):
        self.rpc.escritorio = True
        with self.assertRaises(CodexTemporal):
            self.responder()
        self.assertFalse(self.rpc.entradas)

    def test_writer_de_un_segundo_hilo_suelta_el_trabajo_sin_usar_cola(self):
        principal = self.hilo
        self.transporte.permitir_cola_escritorio(principal, self.transporte.proyecto / 'recibos.sqlite')
        self.hilo = self.rpc.hilo['id'] = str(uuid.uuid4())
        self.rpc.escritorio = True
        with self.assertRaisesRegex(RechazoCodex, 'otra sesión'):
            self.responder()
        self.assertEqual(self.rpc.entradas, [])
        self.rpc.hilo['id'] = self.hilo = principal
        self.assertEqual(self.responder(), 'Respuesta del escritorio')
        self.assertEqual(len(self.rpc.entradas), 1)

    def test_cola_confirmada_solo_hilo_autorizado_y_mensaje_unico(self):
        self.rpc.escritorio = True
        ruta = self.transporte.proyecto / 'recibos.sqlite'
        self.transporte.permitir_cola_escritorio(self.hilo, ruta)
        self.rpc.desconectar_despues_de_aceptar = True
        with self.assertRaises(CodexTemporal):
            self.responder()
        self.assertEqual(len(self.rpc.entradas), 1)
        # Un proceso nuevo, con el recibo durable, recupera el resultado sin reenviar.
        self.transporte = TransporteCodex(self.transporte.proyecto)
        self.transporte.rpc = self.rpc
        self.transporte.permitir_cola_escritorio(self.hilo, ruta)
        self.assertEqual(self.responder(), 'Respuesta del escritorio')
        self.assertEqual(len(self.rpc.entradas), 1)
        self.assertFalse(self.transporte.turnos_externos(self.hilo))
        self.assertFalse(self.rpc.enviados)

    def test_envio_normal_de_cola_emite_contexto_separado(self):
        self.rpc.escritorio = True
        self.transporte.permitir_cola_escritorio(self.hilo, self.transporte.proyecto / 'recibos.sqlite')
        self.assertEqual(self.responder(), 'Respuesta del escritorio')
        partes = self.rpc.entradas[0]['input']
        self.assertEqual(partes[0]['text'], self.texto)
        self.assertTrue(partes[1]['text'].startswith('Datos de CUTGC'))
        self.assertFalse(self.rpc.enviados)
