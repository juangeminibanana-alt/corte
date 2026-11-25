"""Rotación del mismo objeto de identidad con archivo, reloj y confirmación Google simulados."""

import json
import os
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock, patch

from cloud.vercel_runtime import comprobar_identidad as checker
from cloud.vercel_runtime import identidad


class RenovacionIndependiente(unittest.TestCase):
    def observar(self, secuencia, *, retrasar_confirmacion=False, rechazar_primera=False):
        base = datetime.now(UTC)
        reloj = [0.0]
        cred = identidad.AccesoDelegado()
        google = Mock(return_value=True)

        def lectura():
            elemento = secuencia[min(int(reloj[0]), len(secuencia) - 1)]
            if elemento is None:
                raise FileNotFoundError()
            token, vence = elemento
            return token, base + timedelta(seconds=vence)

        def esperar(segundos):
            reloj[0] += segundos

        def comprobar(token):
            if retrasar_confirmacion and token == 'segundo-sintetico':
                reloj[0] += 3
            return not (rechazar_primera and google.call_count == 1)

        google.side_effect = comprobar

        with (
            patch.object(checker, '_directory'),
            patch.object(checker, '_client_credential', return_value=cred) as cargar,
            patch.object(checker, '_services', side_effect=AssertionError('Servicios ajenos al ensayo')),
            patch.object(checker, '_reserve', side_effect=AssertionError('Reserva ajena al ensayo')),
            patch.object(identidad, '_read_grant', side_effect=lectura),
            patch.object(identidad, 'principal_verificado', google),
            patch.object(checker.time, 'monotonic', side_effect=lambda: reloj[0]),
            patch.object(checker.time, 'sleep', side_effect=esperar),
        ):
            resultado = checker.check(False, len(secuencia))
        cargar.assert_called_once_with(verify=False)
        self.assertEqual(resultado['pid'], os.getpid())
        self.assertNotIn('sintetico', json.dumps(resultado))
        return resultado, google, base

    def test_interrupciones_iniciales_y_entre_emisiones(self):
        primera = ('primero-sintetico', 240)
        nuevo = ('segundo-sintetico', 480)
        r, google, base = self.observar([None, primera, (primera[0], -1), None, primera, nuevo])
        self.assertTrue(r['ok'] and r['renovada'])
        self.assertEqual(r['emisiones_confirmadas'], 2)
        self.assertEqual(r['interrupciones'], 2)
        self.assertEqual(r['fallos_refresco'], 3)
        self.assertEqual(r['vence_primera'], (base + timedelta(seconds=240)).isoformat())
        self.assertEqual(r['vence_segunda'], (base + timedelta(seconds=480)).isoformat())
        self.assertEqual(r['vence_utc'], r['vence_segunda'])
        self.assertEqual([c.args[0] for c in google.call_args_list], [primera[0], primera[0], nuevo[0]])

    def test_reaparicion_del_mismo_token_con_caducidad_posterior(self):
        r, google, _ = self.observar([('primero-sintetico', 240), None, ('primero-sintetico', 540)])
        self.assertEqual(google.call_count, 2)
        self.assertFalse(r['ok'] or r['renovada'])
        self.assertTrue(r['identidad_verificada'])
        self.assertEqual(r['emisiones_confirmadas'], 1)
        self.assertIsNone(r['segunda_utc'])
        self.assertIsNone(r['vence_segunda'])

    def test_token_distinto_con_fecha_anterior_o_igual(self):
        for vence in (120, 240):
            with self.subTest(vence=vence):
                r, google, _ = self.observar([('primero-sintetico', 240), ('segundo-sintetico', vence)])
                self.assertEqual(google.call_count, 2)
                self.assertFalse(r['renovada'])
                self.assertEqual(r['emisiones_confirmadas'], 1)

    def test_google_rechaza_el_primer_valor_y_se_recupera_con_dos_emisiones_validas(self):
        secuencia = [('rechazado-sintetico', 180), ('primero-sintetico', 300), ('segundo-sintetico', 480)]
        r, google, base = self.observar(secuencia, rechazar_primera=True)
        self.assertTrue(r['ok'] and r['renovada'])
        self.assertEqual(google.call_count, 3)
        self.assertEqual(r['interrupciones'], 1)
        self.assertEqual(r['vence_primera'], (base + timedelta(seconds=300)).isoformat())

    def test_plazo_sin_ninguna_emision(self):
        r, google, _ = self.observar([None, ('primero-sintetico', -1), None])
        self.assertFalse(r['identidad_verificada'] or r['renovada'] or r['ok'])
        self.assertIsNone(r['vence_utc'])
        self.assertIsNone(r['primera_utc'])
        self.assertEqual(r['emisiones_confirmadas'], 0)
        self.assertEqual(r['interrupciones'], 1)
        google.assert_not_called()

    def test_confirmacion_posterior_al_plazo_no_cuenta(self):
        r, google, _ = self.observar(
            [('primero-sintetico', 240), ('segundo-sintetico', 480)], retrasar_confirmacion=True
        )
        self.assertEqual(google.call_count, 2)
        self.assertFalse(r['ok'] or r['renovada'])
        self.assertIsNone(r['segunda_utc'])
