from io import BytesIO
from unittest import TestCase
from unittest.mock import patch

from PIL import Image

from cloud import video_cover_proxy as covers
from creatorhub.errores import ErrorDominio


class VideoCoverTest(TestCase):
    def setUp(self):
        covers._thumbnail.cache_clear()
        self.addCleanup(covers._thumbnail.cache_clear)

    def test_portrait_is_resized_and_recent_download_is_reused(self):
        original = BytesIO()
        with Image.new('RGB', (600, 900)) as picture:
            picture.save(original, 'PNG')
        with patch.object(covers, '_download', return_value=original.getvalue()) as download:
            url = 'https://p16.tiktokcdn.com/frame.jpg'
            first = covers.image_response(url)
            self.assertEqual(first.mimetype, 'image/jpeg')
            self.assertEqual(covers.image_response(url).data, first.data)
            download.assert_called_once_with(url)
            with Image.open(BytesIO(first.data)) as image:
                self.assertEqual(image.size, (373, 560))

    def test_unavailable_image_does_not_persist_as_a_cached_result(self):
        with patch.object(covers, '_download', return_value=b'unavailable') as download:
            for _ in range(2):
                with self.assertRaises(ErrorDominio):
                    covers.image_response('https://p16.tiktokcdn.com/missing.jpg')
            self.assertEqual(download.call_count, 2)

    def test_comment_photo_keeps_detail_orientation_and_removes_metadata(self):
        original = BytesIO()
        with Image.new('RGB', (1300, 760)) as picture:
            exif = Image.Exif()
            exif[274] = 6
            exif[315] = 'synthetic author'
            picture.save(original, 'JPEG', exif=exif)
        with patch.object(covers, '_download_comment', return_value=original.getvalue()):
            res = covers.comment_image_response('https://p16.tiktokcdn.com/photo.jpg')
        self.assertEqual(res.mimetype, 'image/webp')
        self.assertIn('no-store', res.headers['Cache-Control'])
        self.assertNotIn(b'synthetic author', res.data)
        with Image.open(BytesIO(res.data)) as delivered:
            self.assertEqual(delivered.size, (760, 1300))
        with patch.object(covers, '_download_comment', return_value=b'not an image'):
            with self.assertRaises(ErrorDominio) as failure:
                covers.comment_image_response('https://p16.tiktokcdn.com/photo.jpg')
            self.assertEqual(failure.exception.http, 404)
