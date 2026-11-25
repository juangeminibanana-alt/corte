"""Cubre exclusiones de material local y la política pública necesaria para Vite."""
import hashlib
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

import preparar_fuentes_vercel as fuentes


class PrepararFuentes(unittest.TestCase):
    def test_comando_de_entrega_corto_con_interfaz_comun(self):
        with tempfile.TemporaryDirectory() as tmp:
            carpeta = Path(tmp)
            entrega = carpeta / 'entrega'
            entrega.mkdir()
            origen = 'https://cutgc-estudio.vercel.app'
            recursos = {'index.html': b'CUTGC', 'assets/main.js': b'aplicacion',
                        'cutgc-servicio.json': json.dumps({'origin': origen}).encode()}
            manifiesto = {'origen': origen, 'index_html_sha256': hashlib.sha256(recursos['index.html']).hexdigest()}
            for sistema, nombre, prefijo in (('android', 'CUTGC.apk', 'assets/web/'),
                                             ('windows', 'CUTGC.zip', 'CreatorHub/_internal/ui/')):
                archivo = entrega / nombre
                with ZipFile(archivo, 'w') as z:
                    for ruta, contenido in recursos.items():
                        z.writestr(prefijo + ruta, contenido)
                    z.writestr(prefijo + 'licencias.json', sistema)
                manifiesto[sistema] = {'nombre': nombre, 'sha256': hashlib.sha256(archivo.read_bytes()).hexdigest()}
            (entrega / 'binarios.json').write_text(json.dumps(manifiesto), encoding='utf-8')

            repo, salida = carpeta / 'repo', carpeta / 'subida'
            receta = Path('scripts/compilar_entrega_vercel.sh')
            (repo / 'scripts').mkdir(parents=True)
            for nombre in (Path('vercel.json'), receta):
                shutil.copyfile(fuentes.RAIZ / nombre, repo / nombre)
            subprocess.run(['git', 'init', '-q', str(repo)], check=True)
            with patch.object(fuentes, 'RAIZ', repo), patch.object(fuentes, 'ARCHIVOS', ('vercel.json',)):
                fuentes.preparar(salida, entrega)

            config = json.loads((salida / 'vercel.json').read_bytes())
            comando = config.pop('buildCommand')
            self.assertLessEqual(len(comando), 256)
            self.assertEqual(comando, 'bash ' + receta.as_posix())
            self.assertEqual((salida / receta).read_bytes(), (repo / receta).read_bytes())
            original = json.loads((repo / 'vercel.json').read_bytes())
            del original['buildCommand']
            self.assertEqual(config, original)
            for ruta, contenido in recursos.items():
                self.assertEqual((salida / 'release-native/ui' / ruta).read_bytes(), contenido)

    def test_rechaza_ruta_fuera_de_la_interfaz_apk(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            with ZipFile(base / 'cliente.apk', 'w') as z:
                z.writestr('assets/web/../salida.js', b'fuera')
            with ZipFile(base / 'cliente.apk') as z, self.assertRaisesRegex(ValueError, 'Ruta inválida'):
                fuentes.copiar_interfaz_apk(z, base / 'ui')
            self.assertFalse((base / 'salida.js').exists())

    def test_solo_fuentes_versionadas_y_politica_publica(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, salida = Path(tmp) / 'repo', Path(tmp) / 'subida'
            repo.mkdir()
            subprocess.run(['git', 'init', '-q', str(repo)], check=True)
            publica = 'hub/creatorhub/origen-servicio.json'
            archivos = (publica, 'hub/creatorhub/local.db', 'ui/src/app.ts', 'ui/src/galeria/privado.ts',
                        'ui/src/local.ts', 'ui/src/.env.local', 'spec/contrato-interno.md')
            for nombre in archivos:
                ruta = repo / nombre
                ruta.parent.mkdir(parents=True, exist_ok=True)
                ruta.write_text('ejemplo', encoding='utf-8')
            subprocess.run(['git', '-C', str(repo), 'add', 'ui/src/app.ts', 'ui/src/galeria/privado.ts'],
                           check=True)
            with patch.object(fuentes, 'RAIZ', repo), patch.object(fuentes, 'ARCHIVOS', (publica,)):
                fuentes.preparar(salida, None)
            copiados = {p.relative_to(salida).as_posix() for p in salida.rglob('*') if p.is_file()}
            self.assertEqual(copiados, {publica, 'ui/src/app.ts', '.vercelignore', 'package.json'})


if __name__ == '__main__':
    unittest.main()
