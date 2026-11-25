"""Consulta los rankings y los videos relacionados de TikTok Marketing API."""
from __future__ import annotations

import json
import re
from urllib.parse import urlsplit

from flask import jsonify, request

from cloud.business_transport import BusinessTransport
from cloud.discovery_previews import DiscoveryPreviews
from cloud.discovery_virales import TrendingVideoFeed
from cloud.video_cover_proxy import image_response
from creatorhub.errores import ErrorDominio


_ID = re.compile(r'[0-9]{1,22}')
_COUNTRY = re.compile(r'[A-Z]{2}')
_PERIODS = {'1', '7', '30', '120'}


def _invalid():
    return ErrorDominio('parametros_invalidos', 'Revisa el país, el periodo y el hashtag de la consulta.', http=422)


def _upstream():
    return ErrorDominio('proveedor_no_disponible', 'TikTok devolvió un formato de tendencias inesperado.', http=502)


def _rows(data, field):
    rows = data.get(field)
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise _upstream()
    return rows


def _id(row, field):
    value = str(row.get(field, ''))
    if not _ID.fullmatch(value):
        raise _upstream()
    return value


def _count(value):
    if type(value) is int and value >= 0:
        return value
    if isinstance(value, str) and re.fullmatch('[0-9]{1,20}', value):
        return int(value)
    return None


def _share_url(value, video_id):
    if not isinstance(value, str) or len(value) > 4096 or re.search(r'[\s\\\x00-\x1f]', value):
        return None
    try:
        url = urlsplit(value)
    except ValueError:
        return None
    if url.scheme != 'https' or url.netloc.lower() not in ('www.tiktok.com', 'tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'):
        return None
    if url.netloc.lower() in ('vm.tiktok.com', 'vt.tiktok.com'):
        return value if re.fullmatch(r'/[a-zA-Z0-9]+/?', url.path) else None
    if re.fullmatch(r'/(?:@[^/]+/video|share/video)/' + video_id + r'/?|/t/[a-zA-Z0-9]+/?', url.path):
        return value
    return None


class DiscoveryClient(BusinessTransport):
    def hashtags(self, advertiser_id, token, country, days):
        data = self._call('discovery/trending_list/', {
            'advertiser_id': advertiser_id, 'discovery_type': 'HASHTAG',
            'country_code': country, 'date_range': days + 'DAY',
        }, token=token)
        filters = data.get('filter_info', {})
        if (not isinstance(filters, dict) or filters.get('country_code', country) != country
                or filters.get('date_range', days + 'DAY') != days + 'DAY'):
            raise _upstream()
        items = []
        for row in _rows(data, 'list'):
            name = row.get('hashtag_name')
            if not isinstance(name, str) or not name.strip():
                raise _upstream()
            countries = row.get('top_country_list')
            if countries is None:
                countries = []
            if not isinstance(countries, list):
                raise _upstream()
            items.append({
                'id': _id(row, 'hashtag_id'), 'nombre': name.strip(),
                'puesto': _count(row.get('rank_position')), 'publicaciones': _count(row.get('posts')),
                'vistas': _count(row.get('views')), 'paises': list(dict.fromkeys(
                    p for p in countries if isinstance(p, str) and _COUNTRY.fullmatch(p))),
            })
        return {'items': items}

    def video_groups(self, advertiser_id, token, country, days, hashtag_ids):
        data = self._call('discovery/video_list/', {
            'advertiser_id': advertiser_id, 'discovery_type': 'HASHTAG', 'country_code': country,
            'date_range': days + 'DAY', 'hashtag_ids': json.dumps(hashtag_ids),
        }, token=token)
        groups = {}
        for group in _rows(data, 'list'):
            hashtag_id = _id(group, 'hashtag_id')
            if hashtag_id not in hashtag_ids:
                continue
            items = groups.setdefault(hashtag_id, [])
            for row in _rows(group, 'top_video_list'):
                video_id = _id(row, 'video_id')
                items.append({
                    'id': video_id, 'enlace': _share_url(row.get('share_url'), video_id),
                    'reproductor': 'https://www.tiktok.com/player/v1/' + video_id,
                    'portada_url': f'/api/tendencias/videos/{video_id}/portada',
                })
        return groups

    def videos(self, advertiser_id, token, country, days, hashtag_id):
        groups = self.video_groups(advertiser_id, token, country, days, [hashtag_id])
        return {'items': groups.get(hashtag_id, [])}


def _filters():
    if any(key not in {'pais', 'dias'} or len(values) != 1 for key, values in request.args.lists()):
        raise _invalid()
    country = request.args.get('pais', 'MX')
    days = request.args.get('dias', '30')
    if not _COUNTRY.fullmatch(country) or days not in _PERIODS:
        raise _invalid()
    return country, days


def install_discovery(app, connection, client=None):
    client = client or DiscoveryClient()
    feed = TrendingVideoFeed(client)
    previews = DiscoveryPreviews()

    @app.get('/api/tendencias/videos')
    def discovery_trending_videos():
        country, days = _filters()
        account = connection.credentials()
        result = feed.get(*account, country, days)
        previews.remember(*account, result['items'])
        return jsonify(result)

    @app.get('/api/tendencias/hashtags')
    def discovery_hashtags():
        country, days = _filters()
        return jsonify(client.hashtags(*connection.credentials(), country, days))

    @app.get('/api/tendencias/hashtags/<hashtag_id>/videos')
    def discovery_videos(hashtag_id):
        if not _ID.fullmatch(hashtag_id):
            raise _invalid()
        country, days = _filters()
        account = connection.credentials()
        result = client.videos(*account, country, days, hashtag_id)
        previews.remember(*account, result['items'])
        return jsonify(result)

    def preview(video_id):
        if not _ID.fullmatch(video_id):
            raise _invalid()
        return previews.get(*connection.credentials(), video_id)

    @app.get('/api/tendencias/videos/<video_id>/ficha')
    def discovery_video_detail(video_id):
        data = dict(preview(video_id))
        cover = data.pop('thumbnail_url')
        return jsonify(**data, portada_url=f'/api/tendencias/videos/{video_id}/portada' if cover else None)

    @app.get('/api/tendencias/videos/<video_id>/portada')
    def discovery_video_cover(video_id):
        cover = preview(video_id)['thumbnail_url']
        if not cover:
            raise ErrorDominio('sin_portada', 'TikTok no ofrece una portada para este video.', 404)
        return image_response(cover)
