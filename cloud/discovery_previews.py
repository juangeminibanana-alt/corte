"""Metadatos que TikTok muestra en la página pública del mismo video de Discovery."""
import hashlib
import http.client
import json
import re
from collections import OrderedDict
from concurrent.futures import Future
from html.parser import HTMLParser
from threading import BoundedSemaphore, Lock
from time import monotonic
from urllib.parse import urljoin, urlsplit

from creatorhub.errores import ErrorDominio


def _empty():
    return dict(titulo=None, autor=None, vistas=None, likes=None, comentarios=None,
                publicado_at=None, thumbnail_url=None)


def _unavailable():
    return ErrorDominio('vista_previa_no_disponible', 'TikTok no pudo cargar la vista previa del video.', 502)


def _text(value, limit):
    return value.strip()[:limit] if isinstance(value, str) and value.strip() else None


def _integer(value):
    return int(value) if re.fullmatch(r'[0-9]{1,20}', str(value)) else None


class _PublicVideo(HTMLParser):
    def __init__(self, video_id):
        super().__init__()
        self.video_id = video_id
        self.in_video_script = False
        self.preview = _empty()

    def handle_starttag(self, tag, attrs):
        if tag == 'script':
            self.in_video_script = dict(attrs).get('id') == '__UNIVERSAL_DATA_FOR_REHYDRATION__'

    def handle_endtag(self, tag):
        if tag == 'script':
            self.in_video_script = False

    def handle_data(self, data):
        if not self.in_video_script:
            return
        try:
            detail = json.loads(data)['__DEFAULT_SCOPE__']['webapp.video-detail']
            item = detail['itemInfo']['itemStruct']
            video = item.get('video')
            if (detail.get('statusCode') != 0 or str(item['id']) != self.video_id or not isinstance(video, dict)
                    or not video or any(item.get(flag) for flag in ('privateItem', 'forFriend', 'secret', 'takeDown', 'isProhibited'))):
                return
            stats = item.get('statsV2') or item.get('stats') or {}
            cover = _text(video.get('cover') or video.get('originCover'), 8192)
            self.preview = dict(titulo=_text(item.get('desc'), 2200), autor=_text((item.get('author') or {}).get('uniqueId'), 128),
                                publicado_at=_integer(item.get('createTime')) or None,
                                vistas=_integer(stats.get('playCount')), likes=_integer(stats.get('diggCount')),
                                comentarios=_integer(stats.get('commentCount')),
                                thumbnail_url=cover if cover and cover.startswith('https://') else None)
        except (KeyError, AttributeError, ValueError, TypeError, RecursionError):
            return


def _video_path(url, video_id):
    p = urlsplit(url)
    if (p.scheme == 'https' and p.netloc in ('www.tiktok.com', 'tiktok.com')
            and re.fullmatch(r'/(?:@[a-zA-Z0-9._-]{1,64}/video|share/video)/' + video_id + r'/?', p.path)):
        return p.path
    return None


def public_preview(video_id, share_url):
    # Fetch the public permalink without credentials. Only follow this video's
    # canonical TikTok redirects. Login pages and unavailable posts have no preview.
    path = _video_path(share_url or '', video_id) or '/share/video/' + video_id
    try:
        for _ in range(3):
            conn = http.client.HTTPSConnection('www.tiktok.com', timeout=4)
            try:
                conn.request('GET', path, headers={'User-Agent': 'CUTGC/2.4 (+https://cutgc.com.mx)', 'Accept': 'text/html'})
                response = conn.getresponse()
                if response.status in (301, 302, 303, 307, 308):
                    location = response.getheader('Location')
                    path = _video_path(urljoin('https://www.tiktok.com' + path, location or ''), video_id)
                    if not location or not path:
                        return _empty()
                    continue
                if response.status in (401, 403, 404, 410, 451):
                    return _empty()
                if response.status != 200:
                    raise _unavailable()
                if (response.getheader('Content-Type') or '').split(';')[0].strip().lower() != 'text/html':
                    return _empty()
                maximum = 2 * 1024 * 1024
                content = response.read(maximum + 1)
                if len(content) > maximum:
                    return _empty()
            finally:
                conn.close()
            parser = _PublicVideo(video_id)
            parser.feed(content.decode('utf-8', 'replace'))
            return parser.preview
        return _empty()
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise _unavailable() from exc


class DiscoveryPreviews:
    def __init__(self):
        self.sources = OrderedDict()
        self.cache = OrderedDict()
        self.loading = {}
        self.lock = Lock()
        self.capacity = BoundedSemaphore(4)

    @staticmethod
    def _account(advertiser_id, token):
        return advertiser_id, hashlib.sha256(token.encode()).digest()

    def remember(self, advertiser_id, token, items):
        account = self._account(advertiser_id, token)
        with self.lock:
            for item in items:
                key = account, item['id']
                self.sources[key] = (monotonic() + 3600, item.get('enlace'))
                self.sources.move_to_end(key)
            while len(self.sources) > 8192:
                self.sources.popitem(last=False)

    def get(self, advertiser_id, token, video_id):
        with self.lock:
            pair = self.sources.get((self._account(advertiser_id, token), video_id))
            if not pair or pair[0] <= monotonic():
                raise ErrorDominio('video_no_encontrado', 'Actualiza la lista de Tendencias para consultar este video.', 404)
            cached = self.cache.get(video_id)
            if cached and cached[0] > monotonic():
                self.cache.move_to_end(video_id)
                return cached[1]
            future = self.loading.get(video_id)
            if future is None:
                self.loading[video_id] = pending = Future()
        if future is not None:
            return future.result()
        try:
            if not self.capacity.acquire(timeout=1):
                raise ErrorDominio('vista_previa_ocupada', 'Vuelve a abrir la vista previa en unos segundos.', 503)
            try:
                preview = public_preview(video_id, pair[1])
            finally:
                self.capacity.release()
            ttl = 900 if preview['thumbnail_url'] else 300
            with self.lock:
                self.cache[video_id] = (monotonic() + ttl, preview)
                self.cache.move_to_end(video_id)
                if len(self.cache) > 2048:
                    self.cache.popitem(last=False)
            pending.set_result(preview)
            return preview
        except BaseException as exc:
            pending.set_exception(exc)
            raise
        finally:
            with self.lock:
                del self.loading[video_id]
