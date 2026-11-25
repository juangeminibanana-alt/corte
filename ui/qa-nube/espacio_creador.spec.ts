import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ContextoCreador, enEspera, integracionesDeSesion } from '../src/nube/espacioCreador';
import { SeccionTikTokNube } from '../src/pantallas/ajustes/ConexionNube';
import { SeccionMetricas } from '../src/pantallas/ajustes/SeccionMetricas';

afterEach(cleanup);

it('conserva el estudio original y silencia las integraciones de terceros hasta que el servidor las confirme', () => {
  expect(integracionesDeSesion({ cloud: true, authenticated: true })).toBeNull();
  expect(integracionesDeSesion({ espacio_creador: true })).toEqual(enEspera);
  expect(integracionesDeSesion({ espacio_creador: true, integraciones: { pedidos: 'sí', metricas: true } }))
    .toEqual({ ...enEspera, metricas: true });
});

it('el alta de Shop y los ajustes de métricas muestran espera sin pedir claves ni importar archivos', () => {
  render(createElement(ContextoCreador.Provider, { value: enEspera },
    createElement(SeccionTikTokNube), createElement(SeccionMetricas)));
  expect(screen.getByText('Pedidos y productos')).toBeTruthy();
  expect(screen.getByText('Videos con productos')).toBeTruthy();
  expect(screen.getAllByText('En espera de TikTok')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: /importar|autorizar|configurar|clave/i })).toBeNull();
  expect(document.querySelector('input[type="file"],input[type="password"]')).toBeNull();
});
