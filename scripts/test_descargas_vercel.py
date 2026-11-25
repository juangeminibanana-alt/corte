import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from descargas_vercel import preparar


class DescargasVercel(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.raiz = Path(tmp.name)
        self.release = self.raiz / 'binarios'
        self.estaticos = self.raiz / 'preparado'
        self.dist = self.raiz / 'ui/dist'
        self.origen = 'https://estudio-verificado.example'
        politica = self.raiz / 'hub/creatorhub'
        for directorio in (self.dist / 'assets', self.release, self.estaticos / 'creadores', politica):
            directorio.mkdir(parents=True)
        (politica / 'origen-servicio.json').write_bytes((Path(__file__).resolve().parents[1] / 'hub/creatorhub/origen-servicio.json').read_bytes())
        (self.raiz / 'version.json').write_text('{"version":"2.7.0"}')
        (self.dist / 'index.html').write_text('<html>CUTGC</html>')
        (self.dist / 'assets/index-A1234567.js').write_text('const listo=true')
        (self.dist / 'cutgc-servicio.json').write_text(json.dumps({'origin': self.origen}))
        self.pagina = self.estaticos / 'creadores/index.html'
        self.pagina.write_bytes((Path(__file__).resolve().parents[1] / 'ui/public/creadores/index.html').read_bytes())
        self.android = self.release / 'CUTGC-2.7.0-dev.apk'
        self.windows = self.release / 'CUTGC-2.7.0-Windows-x64-candidato.zip'
        self.archivo(self.android, 'assets/web/')
        self.archivo(self.windows, 'CreatorHub/_internal/ui/')
        self.manifiesto()

    def archivo(self, salida, prefijo, reemplazos=None):
        with ZipFile(salida, 'w') as z:
            for path in self.dist.rglob('*'):
                if path.is_file():
                    relativo = path.relative_to(self.dist).as_posix()
                    z.writestr(prefijo + relativo, (reemplazos or {}).get(relativo, path.read_bytes()))

    def manifiesto(self):
        json_datos = {p: {'nombre': archivo.name, 'sha256': hashlib.sha256(archivo.read_bytes()).hexdigest()}
                      for p, archivo in [('android', self.android), ('windows', self.windows)]}
        (self.release / 'binarios.json').write_text(json.dumps(json_datos))

    def preparar(self):
        preparar(self.raiz, self.release, self.estaticos, self.origen)

    def test_empaqueta_pareja_y_publica_sumas(self):
        self.preparar()
        pagina = self.pagina.read_text()
        self.assertNotIn('pendientes de publicación', pagina)
        self.assertNotIn('2.4.28', pagina)
        self.assertIn('Descargar APK de desarrollo', pagina)
        self.assertIn('Descargar candidato para Windows', pagina)
        for archivo in (self.android, self.windows):
            self.assertIn('/descargas/' + archivo.name, pagina)
            copia = self.estaticos / 'descargas' / archivo.name
            self.assertEqual(copia.read_bytes(), archivo.read_bytes())
            self.assertIn(hashlib.sha256(copia.read_bytes()).hexdigest(), (copia.parent / 'SHA256SUMS.txt').read_text())

    def test_rechaza_paquete_con_hash_distinto_al_manifiesto(self):
        self.windows.write_bytes(self.windows.read_bytes() + b'cambio')
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            self.preparar()

    def test_rechaza_paquete_con_otro_origen_incluso_con_hash_valido(self):
        self.archivo(self.windows, '_internal/ui/', {'cutgc-servicio.json': '{"origin":"https://otro.example"}'})
        self.manifiesto()
        with self.assertRaisesRegex(ValueError, 'mismo dominio'):
            self.preparar()

    def test_rechaza_paquetes_que_solo_coinciden_en_nombre(self):
        self.archivo(self.android, 'assets/web/', {'index.html': 'Programa de otra entrega'})
        self.manifiesto()
        with self.assertRaisesRegex(ValueError, 'difiere'):
            self.preparar()

    def test_rechaza_version_anterior(self):
        anterior = self.release / 'CUTGC-2.6.1-dev.apk'
        self.android.rename(anterior)
        self.android = anterior
        self.manifiesto()
        with self.assertRaisesRegex(ValueError, 'versión 2.7.0'):
            self.preparar()

    def test_pagina_del_proyecto_sin_release_ofrece_la_web(self):
        pagina = self.pagina.read_text()
        self.assertIn('pendientes de publicación', pagina)
        self.assertIn('href="/#/inicio"', pagina)
        self.assertNotIn('href="/descargas/', pagina)


if __name__ == '__main__':
    unittest.main()
