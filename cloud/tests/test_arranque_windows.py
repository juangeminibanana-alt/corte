"""Inicialización concurrente de los servicios que Windows prepara al primer uso."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import ssl
import sys
import threading
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hub'))
from creatorhub.cliente_nativo import HttpsCorte
from creatorhub.demo import crear_transporte_demo, sinteticos
from creatorhub.demo.transporte import HOST_API, P_PERFIL


class ServiciosAlPrimerUso(unittest.TestCase):
    def test_catalogo_unico_con_fecha_de_arranque(self):
        ahora = 1795608000
        reloj = Mock()
        reloj.ahora.return_value = ahora
        inicio = threading.Barrier(4)
        with patch.object(sinteticos, 'generar', wraps=sinteticos.generar) as generar:
            transporte = crear_transporte_demo('sinteticos', reloj)
            generar.assert_not_called()
            reloj.ahora.return_value += 3600

            def consultar(_):
                inicio.wait(timeout=10)
                return transporte.manejar('GET', f'https://{HOST_API}{P_PERFIL}', {}, None)

            with ThreadPoolExecutor(max_workers=4) as hilos:
                respuestas = list(hilos.map(consultar, range(4)))
            generar.assert_called_once_with(ahora)
            self.assertTrue(all(r == respuestas[0] and r[0] == 200 for r in respuestas))
            self.assertEqual(transporte.datos.llamadas[P_PERFIL], 4)
            self.assertEqual(len(transporte.datos.ordenes), sinteticos.CIFRAS['pedidos'])

    def test_transporte_https_unico_con_verificacion(self):
        inicio = threading.Barrier(4)
        with patch('creatorhub.cliente_nativo.ssl.create_default_context',
                   wraps=ssl.create_default_context) as configurar:
            http = HttpsCorte()
            with self.assertRaises(ValueError):
                http.pedir('GET', 'https://example.invalid/api/health')
            configurar.assert_not_called()

            def obtener(_):
                inicio.wait(timeout=10)
                return http._abridor()

            with ThreadPoolExecutor(max_workers=4) as hilos:
                abridores = list(hilos.map(obtener, range(4)))
            configurar.assert_called_once_with()
            self.assertTrue(all(op is abridores[0] for op in abridores))
            https = next(h for h in abridores[0].handlers if hasattr(h, 'https_open'))
            self.assertEqual(https._context.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(https._context.check_hostname)
