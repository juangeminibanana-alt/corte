"""El worker opera únicamente sobre el proyecto, cuenta y conversaciones designados."""
import json
import os
from dataclasses import replace
from pathlib import Path
import tempfile
import sys
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hub'))
from creatorhub import chat_puente_windows as puente
from creatorhub.cliente_nativo import respuesta


def uuid():
    return str(uuid4())


class WindowsCodexTests(unittest.TestCase):
    def setUp(self):
        temporal = tempfile.TemporaryDirectory()
        self.addCleanup(temporal.cleanup)
        self.carpeta = Path(temporal.name)
        self.config = puente.Configuracion(self.carpeta, 'a' * 64, uuid(), uuid(), 'Taller')
        self.ruta = self.carpeta / 'vinculos.sqlite'
        self.vinculos = puente.Vinculos(self.ruta, self.config)
        self.trabajo = dict(chat=self.config.chat_inicial, solicitud_id=uuid(), intento=uuid(),
                            texto='Prueba local', contexto={'prenda': 'prueba'}, titulo='Taller')
        self.nube, self.codex = Mock(), Mock()
        self.codex.responder.return_value = {'respuesta': 'Texto ficticio de la prenda.'}
        self.worker = puente.Puente(self.config, self.vinculos, self.nube)

    def test_guardar_respuesta_antes_de_http_y_retomar_tras_reinicio(self):
        self.nube.enviar.side_effect = [{'trabajo': self.trabajo}, OSError('red')]
        with self.assertRaises(OSError):
            self.worker.paso(self.codex)
        otro = puente.Puente(self.config, puente.Vinculos(self.ruta, self.config), self.nube)
        self.nube.enviar.side_effect = [{'trabajo': {**self.trabajo, 'intento': uuid()}}, {'ok': True}]
        self.assertEqual(otro.paso(self.codex), 'turno_entregado')
        self.codex.crear.assert_not_called()
        self.codex.responder.assert_called_once_with(self.config.hilo_inicial, self.trabajo['solicitud_id'],
                                                    self.trabajo['texto'], self.trabajo['contexto'])
        llamadas = self.nube.enviar.call_args_list
        self.assertEqual(llamadas[2].args, ('tomar', {'reanudar': True}))
        self.assertEqual(llamadas[-1].args[1]['respuesta'], self.codex.responder.return_value['respuesta'])
        self.assertNotEqual(llamadas[-1].args[1]['intento'], self.trabajo['intento'])

    def test_temporal_reconcilia_misma_solicitud_en_hilo_nuevo(self):
        self.trabajo.update(chat=uuid())
        self.codex.crear.return_value = uuid()
        self.codex.responder.side_effect = [RuntimeError('ocupado'), {'respuesta': 'Lista de tomas'}]
        self.nube.enviar.side_effect = [{'trabajo': self.trabajo}, {'trabajo': self.trabajo}, {'ok': True}]
        with self.assertRaises(RuntimeError):
            self.worker.paso(self.codex)
        self.assertEqual(self.worker.paso(self.codex), 'turno_entregado')
        self.codex.crear.assert_called_once()
        turnos = self.codex.responder.call_args_list
        self.assertEqual(turnos[0], turnos[1])
        self.assertEqual(turnos[0].args[:2], (self.codex.crear.return_value, self.trabajo['solicitud_id']))
        self.assertEqual(self.nube.enviar.call_args_list[1].args, ('tomar', {'reanudar': True}))

    def test_ficha_publica_del_producto_seleccionado_en_el_turno(self):
        ref = {'producto_id': '8123', 'nombre': 'Suéter de muestra', 'foto': {'base64': 'foto'},
               'publicacion_vendedor': {'estado': 'pendiente_dispositivo'}}
        publicacion = {'estado': 'disponible', 'atributos': [{'nombre': 'Material', 'valor': 'Lino'}]}
        self.trabajo['contexto'] = {'referencia_prenda': ref}
        self.nube.enviar.side_effect = [{'trabajo': self.trabajo}, {'ok': True}]
        with patch.object(puente.chat_ficha_publica, 'consultar', return_value=publicacion) as consulta:
            self.worker.paso(self.codex)
            consulta.assert_called_once_with('8123')
        enviada = self.codex.responder.call_args.args[-1]['referencia_prenda']
        self.assertEqual(enviada, {**ref, 'publicacion_vendedor': publicacion})

    def test_no_consulta_otra_prenda_o_una_ficha_ya_resuelta(self):
        for pid, estado, disponible in [('8123', 'disponible', True), ('123', 'pendiente_dispositivo', False),
                                        ('https://otro.invalid', 'pendiente_dispositivo', True)]:
            with self.subTest(pid=pid):
                contexto = {'prenda_elegida_disponible': disponible, 'referencia_prenda': {
                    'producto_id': pid, 'publicacion_vendedor': {'estado': estado}}}
                with patch.object(puente.chat_ficha_publica, 'consultar') as consulta:
                    self.vinculos.respuesta(self.config.chat_inicial, uuid(), 'Pregunta', contexto, 'Taller', self.codex)
                    consulta.assert_not_called()

    def test_recupera_reserva_si_se_corto_el_http_tras_reclamar(self):
        self.worker.reanudar = False
        self.nube.enviar.side_effect = [OSError('red'), {'trabajo': self.trabajo}, {'ok': True}]
        with self.assertRaises(OSError):
            self.worker.paso(self.codex)
        self.worker.paso(self.codex)
        self.assertEqual(self.nube.enviar.call_args_list[1].args, ('tomar', {'reanudar': True}))
        self.codex.responder.assert_called_once()

    @unittest.skipUnless(os.name == 'nt', 'Bloqueo específico de Windows')
    def test_solo_un_worker_y_libera_al_final(self):
        with puente.instancia_unica(self.carpeta) as primero:
            self.assertTrue(primero)
            with puente.instancia_unica(self.carpeta) as segundo:
                self.assertFalse(segundo)
        with puente.instancia_unica(self.carpeta) as despues:
            self.assertTrue(despues)

    def test_directos_se_sincronizan_solo_una_vez_tras_confirmacion(self):
        turn = {'turno_id': uuid(), 'texto': 'Qué grabamos', 'respuesta': 'Primero el cuello.',
                'imagenes': [{'mime': 'image/png', 'base64': 'aW1hZ2Vu'}]}
        self.codex.turnos_externos.return_value = [turn]
        self.nube.enviar.side_effect = [puente.NubeOcupada(409), {'ok': True}]
        self.worker.sincronizar(self.codex, 100)
        self.assertEqual(self.vinculos.importados(self.config.chat_inicial), set())
        self.worker.sincronizar(self.codex, 140)
        self.worker.sincronizar(self.codex, 200)
        self.assertEqual(self.nube.enviar.call_count, 2)
        self.assertEqual(self.nube.enviar.call_args.args, ('importar', {**turn, 'chat': self.config.chat_inicial,
                                                                        'titulo': 'Taller', 'principal': True}))

    def test_entrega_mismos_adjuntos_al_recuperar_envio_y_lee_texto_legado(self):
        from hashlib import sha256
        adjuntos = [{'mime': 'image/png', 'base64': 'aW1hZ2Vu'}]
        self.codex.responder.return_value = {'respuesta': 'Tu imagen.', 'imagenes': adjuntos}
        self.nube.enviar.side_effect = [{'trabajo': self.trabajo}, OSError('fuera de línea')]
        with self.assertRaises(OSError):
            self.worker.paso(self.codex)
        nueva = puente.Puente(self.config, puente.Vinculos(self.ruta, self.config), self.nube)
        self.nube.enviar.side_effect = [{'trabajo': self.trabajo}, {'ok': True}]
        self.assertEqual(nueva.paso(self.codex), 'turno_entregado')
        self.assertEqual(self.nube.enviar.call_args.args[1]['imagenes'], adjuntos)
        self.codex.responder.assert_called_once()
        legado = uuid()
        with self.vinculos.db() as db:
            db.execute('INSERT INTO respuestas(solicitud,chat,huella,respuesta) VALUES(?,?,?,?)',
                       (legado, self.config.chat_inicial, sha256(b'Hola').hexdigest(), 'Hola otra vez'))
        self.assertEqual(self.vinculos.respuesta(self.config.chat_inicial, legado, 'Hola', {}, 'Taller', self.codex),
                         {'respuesta': 'Hola otra vez'})

    def test_rechazo_de_imagen_completa_el_mismo_turno_y_repite_el_aviso_tras_corte(self):
        self.codex.responder.return_value = {'respuesta': 'Imagen generada.', 'imagenes': [{'mime': 'image/png', 'base64': 'YQ=='}]}
        for estado in (413, 422):
            with self.subTest(estado=estado):
                trabajo = {**self.trabajo, 'solicitud_id': uuid()}
                self.nube.enviar.side_effect = [{'trabajo': trabajo}, puente.NubeOcupada(estado), OSError('red')]
                with self.assertRaises(OSError):
                    self.worker.paso(self.codex)
                aviso = self.nube.enviar.call_args.args[1]
                self.assertNotIn('imagenes', aviso)
                self.assertIn('no pudo adjuntarla', aviso['respuesta'])
                self.assertEqual(aviso['solicitud_id'], trabajo['solicitud_id'])
                self.assertEqual(aviso['intento'], trabajo['intento'])
                self.nube.enviar.side_effect = [{'trabajo': trabajo}, {'ok': True}]
                nuevo = puente.Puente(self.config, puente.Vinculos(self.ruta, self.config), self.nube)
                self.assertEqual(nuevo.paso(self.codex), 'turno_entregado')
                self.assertEqual(self.nube.enviar.call_args.args, ('completar', aviso))

    def test_importacion_rechazada_no_bloquea_el_siguiente_turno(self):
        primero = {'turno_id': uuid(), 'texto': 'Imagen', 'respuesta': 'Generada',
                   'imagenes': [{'mime': 'image/png', 'base64': 'YQ=='}]}
        segundo = {'turno_id': uuid(), 'texto': 'Más ideas', 'respuesta': 'Dos propuestas'}
        self.codex.turnos_externos.return_value = [primero, segundo]
        self.nube.enviar.side_effect = [puente.NubeOcupada(422), puente.NubeOcupada(422), {'ok': True}]
        self.assertTrue(self.worker.sincronizar(self.codex, 200))
        self.assertEqual(self.nube.enviar.call_args.args[1]['turno_id'], segundo['turno_id'])
        self.assertEqual(self.vinculos.importados(self.config.chat_inicial), {primero['turno_id'], segundo['turno_id']})

    def test_no_reasigna_hilo_configurado_ni_solicitud(self):
        otra = puente.Configuracion(self.carpeta, 'b' * 64, self.config.chat_inicial, self.config.hilo_inicial, 'Taller')
        with self.assertRaises(ValueError):
            puente.Vinculos(self.ruta, otra)
        self.nube.enviar.side_effect = [{'trabajo': self.trabajo}, {'ok': True},
                                       {'trabajo': {**self.trabajo, 'texto': 'Mensaje distinto'}}, {'ok': True}]
        self.worker.paso(self.codex)
        self.assertEqual(self.worker.paso(self.codex), 'turno_rechazado')
        self.assertEqual(self.nube.enviar.call_args.args[0], 'fallar')
        self.codex.responder.assert_called_once()

    def test_cambio_login_codex_no_reasigna_historial_del_proyecto(self):
        self.vinculos.verificar_cuenta_codex('c' * 64)
        otro = puente.Vinculos(self.ruta, self.config)
        otro.verificar_cuenta_codex('c' * 64)
        with self.assertRaises(ValueError):
            otro.verificar_cuenta_codex('d' * 64)

    def test_registra_principal_vacio_despues_de_confirmacion(self):
        self.nube.enviar.side_effect = [OSError('desconectado'), {'ok': True}]
        with self.assertRaises(OSError):
            self.worker.registrar_principal()
        self.worker.registrar_principal()
        self.worker.registrar_principal()
        llamadas = self.nube.enviar.call_args_list
        self.assertEqual(len(llamadas), 2)
        self.assertEqual(llamadas[0], llamadas[1])
        self.assertEqual(llamadas[1].args, ('vincular', {'chat': self.config.chat_inicial, 'titulo': 'Taller'}))
        self.codex.responder.assert_not_called()

    def test_cambio_de_sesion_nativa_no_reclama_trabajos_de_otra_cuenta(self):
        http = Mock()
        nube = puente.Nube(self.config.scope, self.carpeta / 'privado', http)
        http.pedir.side_effect = [respuesta({'cache_scope': 'b' * 64}), respuesta({'cache_scope': self.config.scope}),
                                  respuesta({'trabajo': None})]
        with patch.object(puente, 'token_windows', side_effect=['token1', 'token2']):
            with self.assertRaises(puente.NubeOcupada):
                nube.enviar('tomar', {})
            self.assertEqual(nube.enviar('tomar', {}), {'trabajo': None})
        self.assertEqual([c.args[:2] for c in http.pedir.call_args_list],
                         [('GET', '/api/native/session'), ('GET', '/api/native/session'), ('POST', '/api/ia/codex/tomar')])
        self.assertEqual(http.pedir.call_args.kwargs['scope'], self.config.scope)

    def test_config_con_ruta_local_y_uuids_validos(self):
        ruta = self.carpeta / 'config.json'
        datos = dict(proyecto=str(self.carpeta), scope=self.config.scope,
                     chat_inicial=self.config.chat_inicial, hilo_inicial=self.config.hilo_inicial)
        ruta.write_text(json.dumps(datos), encoding='utf-8-sig')
        config = puente.Configuracion.cargar(ruta)
        self.assertEqual(config.hilo_inicial, datos['hilo_inicial'])
        self.assertFalse(config.permitir_cola_escritorio)
        ruta.write_text(json.dumps({**datos, 'permitir_cola_escritorio': 'true'}), encoding='utf-8')
        with self.assertRaises(ValueError):
            puente.Configuracion.cargar(ruta)
        ruta.write_text(json.dumps({**datos, 'scope': 'otro'}), encoding='utf-8')
        with self.assertRaises(ValueError):
            puente.Configuracion.cargar(ruta)

    def test_permiso_local_para_cola_limitado_al_hilo_y_al_login(self):
        self.codex.cuenta.return_value = 'c' * 64
        self.worker.preparar_transporte(self.codex)
        self.codex.permitir_cola_escritorio.assert_not_called()
        permitido = puente.Puente(replace(self.config, permitir_cola_escritorio=True), self.vinculos, self.nube)
        permitido.preparar_transporte(self.codex)
        self.codex.permitir_cola_escritorio.assert_called_once_with(self.config.hilo_inicial,
                                                                    self.carpeta / 'recibos-cola.sqlite')
        self.codex.cuenta.return_value = 'd' * 64
        with self.assertRaises(ValueError):
            permitido.preparar_transporte(self.codex)
        self.assertEqual(self.codex.permitir_cola_escritorio.call_count, 1)


if __name__ == '__main__':
    unittest.main()
