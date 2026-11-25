"""Activación explícita, validación del Drive y aislamiento del comprobador QA."""
import json
import os
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from creatorhub import guiones_vertex

from cloud.app import Settings, create_app
from cloud.firebase_service import credencial_admin
from cloud.vercel_runtime import comprobar_identidad, identidad, launch, storage


class ContextoProduccion(unittest.TestCase):
    def setUp(self):
        self.drive = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, {
            'CUTGC_WIF_PRODUCCION': '1', 'CUTGC_RUNTIME_GOOGLE_WIF': '1',
            'CORTE_RUNTIME': 'vercel-sandbox', 'CORTE_AUTH_PROVIDER': 'firebase',
            'CORTE_DATA_DIR': str(self.drive), 'CORTE_VERCEL_DATA_MODE': 'existing',
            'CORTE_PUBLIC_URL': identidad.ORIGEN_ESTUDIO, 'CUTGC_WEB_ORIGIN': identidad.ORIGEN_ESTUDIO,
            'CUTGC_SANDBOX_NAME': 'cutgc-estudio', 'CUTGC_DRIVE_NAME': 'cutgc-estudio',
            'CORTE_FIREBASE_PROJECT_ID': identidad.PROJECT, 'CORTE_IA_VERTEX_PROJECT': identidad.PROJECT,
            'GOOGLE_CLOUD_PROJECT': identidad.PROJECT,
            'CORTE_FIREBASE_WEB_CONFIG': json.dumps({'projectId': identidad.PROJECT}),
        }, clear=True))
        self.enterContext(patch.object(identidad, 'MOUNT', self.drive))
        self.enterContext(patch.object(launch, 'MOUNT', self.drive))
        self.mount = self.enterContext(patch.object(identidad, 'require_drive', autospec=True))
        self.refresh = self.enterContext(patch.object(identidad.AccesoDelegado, 'refresh', autospec=True))
        self.addCleanup(self.refresh.assert_not_called)

    def test_requiere_dos_banderas_canonicas_y_valida_antes_de_adc(self):
        conflicts = {
            'CUTGC_WIF_PRODUCCION': ('0', 'true'), 'CUTGC_RUNTIME_GOOGLE_WIF': ('0', 'false'),
            'CUTGC_ENSAYO_ACCESO': ('1',), 'CUTGC_ENSAYO_FRIO': ('1',),
            'CORTE_RUNTIME': ('local',), 'CORTE_AUTH_PROVIDER': ('password',),
            'CORTE_PUBLIC_URL': ('http://localhost', identidad.ORIGEN_ESTUDIO + '/'),
            'CUTGC_WEB_ORIGIN': ('https://otro.vercel.app',),
            'CUTGC_SANDBOX_NAME': ('cutgc-qa-wif',), 'CUTGC_DRIVE_NAME': ('cutgc-qa-posix-20261125',),
            'CORTE_DATA_DIR': ('/tmp/extraviado',), 'CORTE_VERCEL_DATA_MODE': ('new',),
            'CORTE_FIREBASE_PROJECT_ID': ('ajeno',), 'CORTE_IA_VERTEX_PROJECT': ('ajeno',),
            'GOOGLE_CLOUD_PROJECT': ('ajeno',), 'CORTE_FIREBASE_WEB_CONFIG': ('{}', 'null', '{"projectId":"ajeno"}'),
            'CORTE_ALLOW_HTTP': ('1',), 'CORTE_TRUST_PROXY': ('1',),
            'FIREBASE_AUTH_EMULATOR_HOST': ('localhost',),
            'GOOGLE_APPLICATION_CREDENTIALS': ('/tmp/fake-key.json',),
            'CORTE_FIREBASE_SERVICE_ACCOUNT_JSON': ('{}',), 'CORTE_VERTEX_SERVICE_ACCOUNT_JSON': ('{}',),
        }
        with patch('firebase_admin.credentials.ApplicationDefault') as adc, patch('google.auth.default') as google:
            for name, values in conflicts.items():
                for value in values:
                    with self.subTest(name=name, value=value), patch.dict(os.environ, {name: value}):
                        with self.assertRaises(ValueError):
                            credencial_admin(identidad.PROJECT)
                        with self.assertRaises(ValueError):
                            guiones_vertex._credenciales()
            adc.assert_not_called()
            google.assert_not_called()
        self.mount.assert_not_called()

    def test_el_lanzador_rechaza_copia_incompleta_drive_qa_y_montaje_ausente_antes_del_flock(self):
        with patch.object(launch, 'shared_secret'), patch.object(launch, 'acquire') as acquire:
            for name in (identidad.MARCADOR, '.traslado-cutgc'):
                marker = self.drive / name
                marker.symlink_to(self.drive / 'inexistente')
                with self.subTest(marker=name), self.assertRaises(ValueError):
                    launch.serve(self.drive, 8000)
                marker.unlink()
            self.mount.side_effect = RuntimeError('sin montaje')
            with self.assertRaises(RuntimeError):
                launch.serve(self.drive, 8000)
            acquire.assert_not_called()
        self.assertEqual(list(self.drive.iterdir()), [])

    def test_montaje_real_con_tmpfs_y_ausencia_de_mount_rw_en_directorio_temporal(self):
        identidad._check_tmpfs()
        with patch.object(storage, 'MOUNT', self.drive), self.assertRaises(RuntimeError):
            storage.require_drive(self.drive)
        self.assertTrue(identidad.enabled())
        self.mount.assert_called_once_with(self.drive)
        with patch.object(identidad, '_check_tmpfs', side_effect=ValueError('sin tmpfs')), self.assertRaises(ValueError):
            identidad.enabled()

    def test_checker_nunca_reserva_ni_ejecuta_servicios_del_ensayo(self):
        with patch.object(comprobar_identidad, '_services') as services, patch.object(comprobar_identidad, '_reserve') as mark:
            for execute in (False, True):
                with self.subTest(execute=execute), self.assertRaises(ValueError):
                    comprobar_identidad.check(execute)
        services.assert_not_called()
        mark.assert_not_called()
        self.mount.assert_not_called()
        self.assertEqual(list(self.drive.iterdir()), [])

    def test_flask_rechaza_settings_que_contradigan_el_runtime_antes_de_abrir_archivos(self):
        settings = Settings(identidad.ORIGEN_ESTUDIO, 'clave-de-prueba' * 3, '', str(self.drive), '/tmp/ui',
                            auth_provider='firebase')
        for changes in ({'public_url': 'https://otro.example'}, {'auth_provider': 'password'},
                        {'allow_http': True}, {'trust_proxy': True}, {'data_dir': str(self.drive / 'otro')}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                create_app(replace(settings, **changes))
        self.assertEqual(list(self.drive.iterdir()), [])
