"""Regresiones del criterio de éxito de la prueba Android."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from android_nativo import (
    modo_acceso_visible,
    instrumentacion_correcta,
    pruebas,
    recuperacion_correcta,
)

ACUSE = """INSTRUMENTATION_RESULT: native_checks=PASS: Keystore, PKCE de navegador con restauracion
INSTRUMENTATION_RESULT: production_data_touched=false
INSTRUMENTATION_CODE: -1
"""
RECUPERACION = """INSTRUMENTATION_RESULT: modo_acceso_apk=navegador
INSTRUMENTATION_RESULT: origen=Callback simulado, sin caída del proceso
INSTRUMENTATION_RESULT: reintento=Nueva WebView
INSTRUMENTATION_RESULT: resultado=Panel, restauración, destino de diagnóstico y reintento comprobados
INSTRUMENTATION_CODE: -1
"""
PANTALLA = """<hierarchy><node package="app.creatorhub.dev" class="android.webkit.WebView">
  <node package="app.creatorhub.dev" text="Tu estudio de creación"/>
  <node package="app.creatorhub.dev" text="Inicia sesión para abrir tus videos, prendas y pedidos en tu espacio privado."/>
  <node package="app.creatorhub.dev" class="android.widget.Button" enabled="true" clickable="true"
    bounds="[10,320][380,390]" text="Continuar con Google"/>
</node></hierarchy>"""


class CriteriosAndroid(unittest.TestCase):
    def test_resultado_instrumentacion(self):
        self.assertTrue(instrumentacion_correcta(ACUSE.replace('\n', '\r\n')))
        for fallo in (ACUSE.replace('PASS:', 'FAIL:'), ACUSE.replace('PKCE de navegador con restauracion', 'Otro ensayo'),
                      ACUSE.replace('-1', '0'),
                      ACUSE.replace('false', 'true'), ACUSE.splitlines()[0],
                      ACUSE + 'INSTRUMENTATION_RESULT: native_checks=FAIL: error\n'):
            with self.subTest(fallo=fallo):
                self.assertFalse(instrumentacion_correcta(fallo))

    def test_acceso_visible_en_cliente_nativo(self):
        descripcion = 'Inicia sesión para abrir tus videos, prendas y pedidos en tu espacio privado.'
        boton = 'Continuar con Google'
        ayuda = 'En el navegador, entra con Google en el sitio oficial de CUTGC, aprueba este dispositivo y vuelve a la app.'
        navegador = PANTALLA.replace(descripcion, ayuda).replace(boton, boton + ' en el navegador')
        self.assertEqual(modo_acceso_visible(PANTALLA), 'selector')
        self.assertEqual(modo_acceso_visible(navegador), 'navegador')
        self.assertEqual(modo_acceso_visible(navegador.replace('text=', 'content-desc=')), 'navegador')
        for xml in ('<hierarchy/>', PANTALLA.replace(boton, 'CUTGC'), navegador.replace(ayuda, descripcion),
                    PANTALLA.replace('app.creatorhub.dev', 'com.android.chrome'), PANTALLA.replace(descripcion, 'Otra pantalla'),
                    PANTALLA.replace('Tu estudio de creación', 'Aprueba este dispositivo'),
                    PANTALLA.replace('android.webkit.WebView', 'android.widget.FrameLayout'),
                    PANTALLA.replace('android.widget.Button', 'android.widget.TextView'), PANTALLA.replace('clickable="true"', 'clickable="false"'),
                    PANTALLA.replace('enabled="true"', 'enabled="false"'), PANTALLA.replace('bounds=', 'visible-to-user="false" bounds='),
                    PANTALLA.replace('[380,390]', '[10,390]')):
            with self.subTest(xml=xml):
                self.assertIsNone(modo_acceso_visible(xml))

    def test_resultado_recuperacion(self):
        self.assertTrue(recuperacion_correcta(RECUPERACION))
        natural = RECUPERACION.replace('Callback simulado, sin caída del proceso', 'La Activity ya mostraba el estado de recuperación')
        self.assertTrue(recuperacion_correcta(natural.replace('Nueva WebView', 'Siguiente pérdida contenida')))
        for fallo in (RECUPERACION.replace('-1', '0'), RECUPERACION.replace('origen=', 'desconocido='),
                      RECUPERACION.replace('Nueva WebView', 'Pendiente'), RECUPERACION.replace('modo_acceso_apk=', 'sin_comprobar='), ACUSE, 'INSTRUMENTATION_CODE: -1',
                      RECUPERACION + 'INSTRUMENTATION_RESULT: fallo=Error',
                      RECUPERACION + 'INSTRUMENTATION_ABORTED: System has crashed.'):
            with self.subTest(fallo=fallo):
                self.assertFalse(recuperacion_correcta(fallo))

    def test_acceso_e_instrumentacion_fallidos_permiten_probar_recuperacion(self):
        def responder(*args, log=None, **_):
            if log:
                log.write((RECUPERACION if args[-1].endswith('PruebaRecuperacion') else ACUSE.replace('PASS:', 'FAIL:')).encode())

        adb = Mock(side_effect=responder)
        with tempfile.TemporaryDirectory() as carpeta, patch('android_nativo.acceso', side_effect=RuntimeError('acceso fallido')):
            ruta = Path(carpeta)
            with patch('builtins.print'), self.assertRaisesRegex(RuntimeError, 'acceso fallido') as fallo:
                pruebas(adb, ruta)
            self.assertIn('PruebasNube', str(fallo.exception))
            self.assertEqual((ruta / 'recuperacion.txt').read_text(), RECUPERACION)
