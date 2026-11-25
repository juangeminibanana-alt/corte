"""Pruebas del contrato entre la pantalla Tendencias y TikTok Marketing API."""
import json
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from flask import Flask

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'hub'))

from cloud.discovery import DiscoveryClient, install_discovery
from cloud.discovery_previews import _PublicVideo, _empty
from cloud.discovery_virales import TrendingVideoFeed
from creatorhub.errores import ErrorDominio


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.transport = Mock()
        self.connection = Mock()
        self.connection.credentials.return_value = ('123456', 'synthetic-token')
        app = Flask(__name__)
        app.register_error_handler(ErrorDominio, lambda exc: ({'error': exc.codigo}, exc.http))
        install_discovery(app, self.connection, DiscoveryClient(self.transport))
        self.web = app.test_client()

    def upstream(self, data, code=0):
        self.transport.return_value = 200, json.dumps({'code': code, 'data': data}).encode()

    def assert_query(self, path, **query):
        (method, resource, headers, body), _ = self.transport.call_args
        self.assertEqual((method, body, headers['Access-Token']), ('GET', None, 'synthetic-token'))
        url = urlsplit(resource)
        self.assertEqual(url.path, '/open_api/v1.3/discovery/' + path + '/')
        self.assertEqual(parse_qs(url.query), {key: [value] for key, value in query.items()})

    def test_regional_counts_in_api_order_preserve_unknown_and_zero(self):
        self.upstream({'list': [
            {'hashtag_id': '998877665544332211', 'hashtag_name': 'cafe', 'rank_position': '1',
             'views': None, 'views_global_lifetime': 1000000, 'posts': 0,
             'top_country_list': ['US', 'MX', 'US']},
            {'hashtag_id': '2', 'hashtag_name': 'pan', 'views': 55321, 'posts': 770},
        ]})
        response = self.web.get('/api/tendencias/hashtags?pais=MX&dias=30')
        self.assertEqual(response.json['items'], [
            {'id': '998877665544332211', 'nombre': 'cafe', 'puesto': 1, 'vistas': None,
             'publicaciones': 0, 'paises': ['US', 'MX']},
            {'id': '2', 'nombre': 'pan', 'puesto': None, 'vistas': 55321,
             'publicaciones': 770, 'paises': []},
        ])
        self.assert_query('trending_list', advertiser_id='123456', discovery_type='HASHTAG',
                          country_code='MX', date_range='30DAY')

    def test_video_groups_and_provider_links(self):
        self.upstream({'list': [
            {'hashtag_id': '2', 'top_video_list': [{'video_id': '900'}]},
            {'hashtag_id': '1', 'top_video_list': [
                {'video_id': '9999999999999999', 'share_url': 'https://www.tiktok.com/@foo/video/9999999999999999',
                 'embed_url': 'https://www.tiktok.com/embed/v2/9999999999999999'},
                {'video_id': '52', 'embed_url': 'https://www.tiktok.com/player/v1/53',
                 'share_url': 'https://www.tiktok.com@invalid.example/@foo/video/52'},
            ]},
        ]})
        response = self.web.get('/api/tendencias/hashtags/1/videos?pais=GB&dias=120')
        self.assertEqual(response.json['items'], [
            {'id': '9999999999999999', 'enlace': 'https://www.tiktok.com/@foo/video/9999999999999999',
             'reproductor': 'https://www.tiktok.com/player/v1/9999999999999999',
             'portada_url': '/api/tendencias/videos/9999999999999999/portada'},
            {'id': '52', 'enlace': None, 'reproductor': 'https://www.tiktok.com/player/v1/52',
             'portada_url': '/api/tendencias/videos/52/portada'},
        ])
        self.assert_query('video_list', advertiser_id='123456', discovery_type='HASHTAG',
                          country_code='GB', date_range='120DAY', hashtag_ids='["1"]')

    def test_invalid_requests_never_reach_credentials_or_tiktok(self):
        self.assertEqual(self.web.get('/api/tendencias/videos?dias=50').status_code, 422)
        for tail in ('?pais=MX&pais=US', '?pais=MEX', '?dias=10', '?access_token=bad', '/abc/videos'):
            with self.subTest(tail=tail):
                self.assertEqual(self.web.get('/api/tendencias/hashtags' + tail).status_code, 422)
        self.connection.credentials.assert_not_called()
        self.transport.assert_not_called()

    def test_feed_combines_one_batch_of_regional_lists_and_deduplicates(self):
        def response(data):
            return 200, json.dumps({'code': 0, 'data': {'list': data}}).encode()

        tags = [{'hashtag_id': str(rank), 'hashtag_name': f'tag{rank}', 'rank_position': str(rank),
                 'top_country_list': ['US'] if rank == 1 else ['MX']} for rank in range(13, 0, -1)]
        groups = [
            {'hashtag_id': '3', 'top_video_list': [{'video_id': '11'}, {'video_id': '12'}]},
            {'hashtag_id': '2', 'top_video_list': [{'video_id': '10'}, {'video_id': '11'}, {'video_id': '11'}]},
            {'hashtag_id': '4', 'top_video_list': [{'video_id': '13'}, {'video_id': '10'}]},
        ]
        self.transport.side_effect = [response(tags), response(groups)]
        ranking = self.web.get('/api/tendencias/videos')
        self.assertEqual(ranking.status_code, 200)
        data = ranking.json
        self.assertEqual((data['pais'], data['dias'], data['hashtags_consultados']), ('MX', 30, 10))
        self.assertEqual(data['fuente'], 'tiktok_discovery_hashtags')
        self.assertGreater(data['actualizado_at'], 0)
        self.assertEqual(data['refrescar_en_s'], 300)
        self.assertEqual([(v['id'], v['puesto'], v['mejor_puesto'], v['hashtags']) for v in data['items']], [
            ('10', 1, 1, ['tag2', 'tag4']), ('11', 2, 1, ['tag2', 'tag3']),
            ('13', 3, 1, ['tag4']), ('12', 4, 2, ['tag3']),
        ])
        self.assert_query('video_list', advertiser_id='123456', discovery_type='HASHTAG',
                          country_code='MX', date_range='30DAY', hashtag_ids=json.dumps(list(map(str, range(2, 12)))))
        self.assertEqual(self.web.get('/api/tendencias/videos?pais=MX&dias=30').json, data)
        self.assertEqual(self.transport.call_count, 2)
        self.assertEqual(self.connection.credentials.call_count, 2)

    def test_feed_does_not_mix_credentials_filters_or_errors_in_cache(self):
        clock = Mock(return_value=0)
        client = Mock()
        client.hashtags.return_value = {'items': []}
        feed = TrendingVideoFeed(client, clock=clock)
        for token, country, days in [('a', 'MX', '30'), ('b', 'MX', '30'), ('a', 'US', '30'), ('a', 'MX', '7')]:
            self.assertEqual(feed.get('1', token, country, days)['items'], [])
        client.video_groups.assert_not_called()
        self.assertEqual(client.hashtags.call_count, 4)
        clock.return_value = 301
        client.hashtags.side_effect = [ErrorDominio('limite', 'Espera', 429), {'items': []}]
        with self.assertRaises(ErrorDominio):
            feed.get('1', 'a', 'MX', '30')
        self.assertEqual(feed.get('1', 'a', 'MX', '30')['items'], [])
        self.assertEqual(client.hashtags.call_count, 6)

    def test_concurrent_feed_requests_share_the_same_upstream_call(self):
        started = Event()
        release = Event()
        client = Mock()

        def ranking(*args):
            started.set()
            self.assertTrue(release.wait(3))
            return {'items': []}

        client.hashtags.side_effect = ranking
        feed = TrendingVideoFeed(client)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = [pool.submit(feed.get, '1', 'token', 'MX', '30') for _ in range(4)]
            self.assertTrue(started.wait(3))
            release.set()
            self.assertTrue(all(task.result()['items'] == [] for task in results))
        client.hashtags.assert_called_once()

    def test_empty_results_invalid_payloads_and_provider_failures_are_distinct(self):
        for tail, payload, code, expected in [
                ('', {'list': []}, 0, 200), ('/1/videos', {'list': []}, 0, 200),
                ('', {}, 0, 502), ('', {'list': [], 'filter_info': {'country_code': 'US'}}, 0, 502),
                ('/1/videos', {'list': [{'hashtag_id': '1'}]}, 0, 502),
                ('', {}, 40104, 409), ('', {}, 40001, 403), ('', {}, 40100, 429)]:
            with self.subTest(tail=tail, payload=payload, code=code):
                self.upstream(payload, code=code)
                response = self.web.get('/api/tendencias/hashtags' + tail)
                self.assertEqual(response.status_code, expected)
                if expected == 200:
                    self.assertEqual(response.json, {'items': []})

    def test_preview_owned_by_discovery_source_lazy_shared_and_empty_independently(self):
        items = [{'video_id': '10'}, {'video_id': '11'}]
        self.upstream({'list': [{'hashtag_id': '1', 'top_video_list': items}, {'hashtag_id': '2', 'top_video_list': []}]})
        cdn = 'https://p16-sign-va.tiktokcdn.com/cover.jpg?signature=temp'
        empty, full = _empty(), dict(_empty(), titulo='Ejemplo', thumbnail_url=cdn)
        base = '/api/tendencias/videos/'
        with (patch('cloud.discovery_previews.public_preview', side_effect=[empty, full]) as fetch,
              patch('cloud.discovery.image_response', return_value=b'jpeg') as image):
            self.assertEqual(self.web.get(base + '10/ficha').status_code, 404)
            self.assertEqual(len(self.web.get('/api/tendencias/hashtags/1/videos').json['items']), 2)
            self.assertEqual(self.web.get('/api/tendencias/hashtags/2/videos').json['items'], [])
            fetch.assert_not_called()
            self.assertIsNone(self.web.get(base + '10/ficha').json['portada_url'])
            self.assertEqual(self.web.get(base + '10/portada').status_code, 404)
            info = self.web.get(base + '11/ficha')
            self.assertEqual(info.json['titulo'], 'Ejemplo')
            self.assertNotIn('signature', info.text)
            self.assertEqual(self.web.get(info.json['portada_url']).data, b'jpeg')
            image.assert_called_once_with(cdn)
            self.connection.credentials.return_value = ('different-advertiser', 'another-token')
            self.assertEqual(self.web.get(base + '11/ficha').status_code, 404)
            self.assertEqual(fetch.call_count, 2)

    def test_public_detail_must_match_visible_video_and_preserves_zero_counts(self):
        one = dict(id='10', desc=' Ejemplo ', createTime='100', video={'cover': 'https://img.example/10'},
                   author={'uniqueId': 'creador'}, statsV2={'playCount': '42', 'diggCount': '0'})
        def read(item, status=0):
            payload = {'__DEFAULT_SCOPE__': {'webapp.video-detail': {'statusCode': status, 'itemInfo': {'itemStruct': item}}}}
            parser = _PublicVideo('10')
            parser.feed('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' + json.dumps(payload) + '</script>')
            return parser.preview
        self.assertEqual(read(one), dict(titulo='Ejemplo', autor='creador', publicado_at=100, vistas=42,
                         likes=0, comentarios=None, thumbnail_url='https://img.example/10'))
        for record, status in [(dict(one, id='20'), 0), (dict(one, privateItem=True), 0),
                               (dict(one, video={}), 0), (one, 10216)]:
            self.assertEqual(read(record, status), _empty())
