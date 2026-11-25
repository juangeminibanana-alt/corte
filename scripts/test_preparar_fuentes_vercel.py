"""Cubre exclusiones de material local y la política pública necesaria para Vite."""
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import preparar_fuentes_vercel as fuentes


class PrepararFuentes(unittest.TestCase):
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
