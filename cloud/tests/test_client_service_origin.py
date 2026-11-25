"""La configuración de distribución y la sesión de cada servicio se verifican sin red."""
import contextlib
import json
import os
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hub'))
from creatorhub import origen_servicio
from creatorhub.cliente_nativo import ClienteNativo

NUEVO = 'https://estudio.cutgc.example'


class OrigenDeClientes(unittest.TestCase):
    def test_politica_rechaza_temporales_rutas_rebote_y_esquemas_ajenos(self):
        self.assertEqual(NUEVO, origen_servicio.validar(NUEVO))
        for host in ('https://id.tmp.now', 'https://id.now.sh', 'https://*.vercel.app', 'http://estudio.example',
                     'https://cuenta@estudio.example', NUEVO + '/', NUEVO + ':443', NUEVO + '?next=otra',
                     'https://corte-git-rama-equipo.vercel.app', 'https://127.0.0.1', NUEVO + '\n'):
            with self.subTest(host=host), self.assertRaises(ValueError):
                origen_servicio.validar(host)

    def test_el_binario_verifica_el_bundle_con_su_pin_interno(self):
        with tempfile.TemporaryDirectory() as ruta, contextlib.ExitStack() as pila:
            ui = Path(ruta) / 'ui'
            ui.mkdir()
            pila.enter_context(patch.dict(os.environ, {'CUTGC_WEB_ORIGIN': 'https://variable-ajena.example'}))
            pila.enter_context(patch.object(sys, 'frozen', True, create=True))
            pila.enter_context(patch.object(sys, '_MEIPASS', ruta, create=True))
            with self.assertRaises(ValueError):
                runpy.run_path(origen_servicio.__file__)
            pila.enter_context(patch.object(sys, '_cutgc_origen_empaquetado', NUEVO, create=True))
            with self.assertRaises(ValueError):
                runpy.run_path(origen_servicio.__file__)
            (ui / 'cutgc-servicio.json').write_text(json.dumps({'origin': NUEVO}), encoding='utf-8')
            self.assertEqual(NUEVO, runpy.run_path(origen_servicio.__file__)['ORIGEN'])
            (ui / 'cutgc-servicio.json').write_text(json.dumps({'origin': 'https://otra.example'}), encoding='utf-8')
            with self.assertRaises(ValueError):
                runpy.run_path(origen_servicio.__file__)

    def test_un_bearer_preexistente_solo_se_reutiliza_con_el_origen_emisor(self):
        datos = {'native_token': 'token-de-prueba', 'expires_at': 4_000_000_000}
        cliente = object.__new__(ClienteNativo)
        cliente.vault = SimpleNamespace(leer=lambda: datos)
        with patch('creatorhub.cliente_nativo.ORIGEN', NUEVO):
            self.assertEqual('', cliente.token())
            datos['service_origin'] = NUEVO
            self.assertEqual('token-de-prueba', cliente.token())
        with patch('creatorhub.cliente_nativo.ORIGEN', origen_servicio.HISTORICO):
            self.assertEqual('', cliente.token())
            del datos['service_origin']
            self.assertEqual('token-de-prueba', cliente.token())
