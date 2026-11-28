import json
from pathlib import Path
import tempfile
from unittest import TestCase
from unittest.mock import Mock, patch

from cloud.google.agenda_titular import activar, _cobertura
from cloud.tests import test_agenda_vitrina


class ActivacionTitularTest(TestCase):
    def test_recibo_unico_y_reinicio(self):
        hub = Mock()
        hub.auth.cuenta.return_value = {'username': 'titular_ensayo'}
        cuenta = test_agenda_vitrina.AgendaVitrinaTests()
        cuenta.setUp()
        self.addCleanup(cuenta.doCleanups)
        hub.almacen.lector.return_value = cuenta.db
        hub.sincronizador.iniciar.return_value = {'sync_id': 1}
        hub.showcase.planificar_vitrina.return_value = dict(activa=True, total=2, creados=1,
                agendados=0, conservados=1, fuera_de_plazo=0)
        with tempfile.TemporaryDirectory() as lugar, patch('cloud.google.agenda_titular._cobertura', return_value={'con_plan': 2}), \
                patch('cloud.google.agenda_titular._comprobar_ficha'), patch('cloud.google.agenda_titular._emitir'):
            activar(hub, Path(lugar))
            info = json.loads((Path(lugar)/'agenda-vitrina-273.json').read_text())
            self.assertTrue(info['terminada'])
            activar(hub, Path(lugar))
        hub.showcase.planificar_vitrina.assert_called_once_with()
        hub.sincronizador.iniciar.assert_called_once_with('completa', 'usuario')

    def test_cobertura_esquema_real(self):
        cuenta = test_agenda_vitrina.AgendaVitrinaTests()
        cuenta.setUp()
        self.addCleanup(cuenta.doCleanups)
        hub = Mock()
        hub.almacen.lector.return_value = cuenta.db
        self.assertEqual(_cobertura(hub)['articulos'], 0)
