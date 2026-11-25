"""Comprueba que el archivo de producción no incorpore Functions ni rutas de despliegues previos."""

import json
import tempfile
import unittest
from pathlib import Path

from archivar_producto_vercel import (
    RAIZ,
    archivar,
    comprobar_enrutamiento,
    configuracion_productiva,
)


class ArchivoProducto(unittest.TestCase):
    def setUp(self):
        carpeta = tempfile.TemporaryDirectory()
        self.addCleanup(carpeta.cleanup)
        self.output = Path(carpeta.name) / 'output'
        csp = "default-src 'none'"
        self.config = configuracion_productiva(csp)
        fuentes = {
            'config.json': json.dumps(self.config).encode(),
            'static/ver-publicacion.html': f'<meta http-equiv="Content-Security-Policy" content="{csp}">'.encode(),
            'static/index.html': b'<html></html>',
            'static/descargas/SHA256SUMS.txt': b'',
            'functions/api/cutgc.func/.vc-config.json': b'{"runtime":"nodejs24.x","handler":"index.mjs"}',
            'functions/cutgc-upload.func/.vc-config.json': b'{"runtime":"edge","entrypoint":"index.js"}',
            'functions/cutgc-upload.func/index.js': (RAIZ / 'vercel/backend/cargas-edge.mjs').read_bytes(),
        }
        for nombre, datos in fuentes.items():
            path = self.output / nombre
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(datos)

    def test_contrato_real(self):
        comprobar_enrutamiento(self.output)

    def test_impide_archivar_una_funcion_anterior(self):
        for nombre in ('api/frio-salud.func', 'api/frio-sesion.func', 'antigua/otra.func'):
            with self.subTest(nombre=nombre):
                sobra = self.output / 'functions' / nombre
                sobra.mkdir(parents=True)
                destino = self.output.parent / 'resultado.tar.gz'
                with self.assertRaisesRegex(ValueError, 'exactamente el gateway'):
                    archivar(self.output, self.output.parent / 'entrega-ausente', destino)
                self.assertFalse(destino.exists())
                sobra.rmdir()

    def test_impide_rutas_ajenas_y_reglas_de_subida_o_api_alteradas(self):
        rutas = self.config['routes']
        for reglas in (
            [*rutas, {'src': '/antigua', 'dest': 'https://prueba.invalid'}],
            [r for r in rutas if r.get('middlewarePath') != 'cutgc-upload'],
            [{**r, 'dest': '/api/antigua'} if r.get('dest') == '/api/cutgc' else r for r in rutas],
        ):
            (self.output / 'config.json').write_text(json.dumps({'version': 3, 'routes': reglas}))
            with self.assertRaisesRegex(ValueError, 'rutas de producción'):
                comprobar_enrutamiento(self.output)

    def test_impide_un_middleware_diferente_con_el_mismo_nombre(self):
        (self.output / 'functions/cutgc-upload.func/index.js').write_text('export default () => {}')
        with self.assertRaisesRegex(ValueError, 'puntos de entrada'):
            comprobar_enrutamiento(self.output)
