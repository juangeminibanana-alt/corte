"""Selección regional de videos según sus puestos en los rankings de Discovery."""
from collections import OrderedDict
from concurrent.futures import Future
from hashlib import sha256
from threading import Lock
from time import monotonic, time


# TikTok recibe hasta diez IDs por petición y devuelve veinte puestos por hashtag.
_MAX_HASHTAGS = 10
_MAX_VIDEOS_PER_HASHTAG = 20
_RANKING_TTL = 300


def _regional_hashtags(items, country):
    selected = {}
    for tag in sorted(items, key=lambda tag: tag['puesto'] or float('inf')):
        if country in tag['paises']:
            selected.setdefault(tag['id'], tag['nombre'].lstrip('#'))
            if len(selected) == _MAX_HASHTAGS:
                break
    return selected


def _rank_videos(tags, groups):
    videos = {}
    best_tag_order = {}
    for tag_order, (tag_id, name) in enumerate(tags.items()):
        seen = set()
        for rank, video in enumerate(groups.get(tag_id, [])[:_MAX_VIDEOS_PER_HASHTAG], 1):
            video_id = video['id']
            if video_id in seen:
                continue
            seen.add(video_id)
            if video_id not in videos:
                videos[video_id] = {**video, 'hashtags': [], 'mejor_puesto': rank}
                best_tag_order[video_id] = tag_order
            item = videos[video_id]
            item['hashtags'].append(name)
            if rank < item['mejor_puesto']:
                item['mejor_puesto'] = rank
                best_tag_order[video_id] = tag_order
            if not item['enlace']:
                item['enlace'] = video['enlace']

    # En igualdad de puesto, primero la presencia en más listas y después
    # el hashtag de mayor rango que otorgó el mejor puesto al video.
    ordered = sorted(videos.values(), key=lambda item: (
        item['mejor_puesto'], -len(item['hashtags']), best_tag_order[item['id']],
    ))
    for position, item in enumerate(ordered, 1):
        item['puesto'] = position
    return ordered


class TrendingVideoFeed:
    def __init__(self, client, *, clock=monotonic):
        self.client = client
        self.clock = clock
        self.cache = OrderedDict()
        self.loading = {}
        self.lock = Lock()

    def get(self, advertiser_id, token, country, days):
        # Cada conexión tiene su caché. Una revinculación cambia la clave.
        key = (advertiser_id, sha256(token.encode()).digest(), country, days)
        with self.lock:
            cached = self.cache.get(key)
            if cached and cached[0] > self.clock():
                self.cache.move_to_end(key)
                return cached[1]
            pending = self.loading.get(key)
            if pending is None:
                self.loading[key] = future = Future()
        if pending is not None:
            return pending.result()
        try:
            ranking = self.client.hashtags(advertiser_id, token, country, days)
            tags = _regional_hashtags(ranking['items'], country)
            groups = self.client.video_groups(advertiser_id, token, country, days, list(tags)) if tags else {}
            result = {
                'items': _rank_videos(tags, groups), 'fuente': 'tiktok_discovery_hashtags',
                'pais': country, 'dias': int(days), 'hashtags_consultados': len(tags),
                'actualizado_at': int(time()), 'refrescar_en_s': _RANKING_TTL,
            }
            with self.lock:
                self.cache[key] = (self.clock() + _RANKING_TTL, result)
                self.cache.move_to_end(key)
                if len(self.cache) > 32:
                    self.cache.popitem(last=False)
            future.set_result(result)
            return result
        except BaseException as error:
            future.set_exception(error)
            raise
        finally:
            with self.lock:
                del self.loading[key]
