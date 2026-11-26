import base64
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock

from PIL import Image
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hub'))
from cloud.community_images import MAX_FILE, image_request, publish_once
from creatorhub.errores import ErrorDominio


ATTEMPT = '22ef45ab-1234-4def-babc-0123456789ab'


def payload(width=360, height=360, fmt='PNG'):
    out = BytesIO()
    with Image.new('RGB', (width, height)) as image:
        image.save(out, fmt)
    return {'solicitud_id': ATTEMPT, 'imagen': {
        'mime': Image.MIME[fmt], 'base64': base64.b64encode(out.getvalue()).decode()}}


class CommentPhotoTests(unittest.TestCase):
    def test_valid_dimensions_formats_and_malformed_images(self):
        for w, h, fmt in ((360, 360, 'PNG'), (1080, 1920, 'JPEG'), (1920, 1080, 'WEBP')):
            _, image = image_request(payload(w, h, fmt))
            self.assertEqual((image.ancho, image.alto), (w, h))
        valid = payload()
        for data in (payload(359, 360), payload(1081, 1081), payload(1921, 360),
                     {**valid, 'imagen': {**valid['imagen'], 'mime': 'image/jpeg'}},
                     {**valid, 'imagen': {'mime': 'image/png', 'base64': '!' * 4}},
                     {**valid, 'imagen': {'mime': 'image/png', 'base64': 'A' * (4 * ((MAX_FILE + 2) // 3) + 4)}}):
            with self.assertRaises(ErrorDominio) as invalid:
                image_request(data)
            self.assertEqual(invalid.exception.http, 422)

    def test_concurrent_same_attempt_can_only_publish_once(self):
        _, image = image_request(payload())
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'registry.sqlite'
            barrier = threading.Barrier(2)
            sent = Mock()
            def submit():
                try:
                    publish_once(path, 'connection', 'owner', ATTEMPT, 'video', 'parent', image,
                                 lambda: barrier.wait(timeout=8), sent)
                    return 'accepted'
                except ErrorDominio as exc:
                    return exc.codigo
            with ThreadPoolExecutor(2) as pool:
                results = list(pool.map(lambda _: submit(), range(2)))
            self.assertIn('accepted', results)
            self.assertLessEqual(set(results), {'accepted', 'envio_sin_confirmar'})
            sent.assert_called_once()

    def test_upload_and_known_rejection_may_retry_but_uncertain_publication_is_durable(self):
        _, image = image_request(payload())
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'registry.sqlite'
            def submit(upload, send):
                publish_once(path, 'connection', 'owner', ATTEMPT, 'video', 'parent', image, upload, send)
            uploaded = {'image_uri': 'uri', 'image_width': 360, 'image_height': 360}
            send = Mock(side_effect=[ErrorDominio('limite', 'Límite', 429), TimeoutError()])
            with self.assertRaises(ErrorDominio):
                submit(Mock(side_effect=ErrorDominio('proveedor_no_disponible', 'Sin carga', 502)), send)
            send.assert_not_called()
            for error in (ErrorDominio, TimeoutError):
                with self.assertRaises(error):
                    submit(lambda: uploaded, send)
            with self.assertRaises(ErrorDominio) as ambiguous:
                submit(self.fail, self.fail)
            self.assertEqual(ambiguous.exception.codigo, 'envio_sin_confirmar')
            self.assertEqual(send.call_count, 2)
