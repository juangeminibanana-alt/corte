import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { epochDeFecha, fijarReloj } from '../src/dominio';
import { PantallaInicio } from '../src/pantallas/inicio/PantallaInicio';

const consulta = vi.hoisted(() => vi.fn());
vi.mock('@/datos', async original => ({
  ...await original<typeof import('../src/datos')>(),
  useConsulta: consulta,
  useSesion: () => ({ datos: { conexion: { estado: 'conectada' }, datos: { hay_datos: true } } }),
  useSync: () => ({}),
}));
afterEach(() => { cleanup(); fijarReloj(null); vi.resetAllMocks(); });

function montar(fecha: string, ventas: number | null): void {
  fijarReloj(() => epochDeFecha('2026-11-21', 10));
  const datos = {
    hoy: { fecha, ventas_centavos: ventas, comision_estimada_centavos: 814, pedidos_validos: 2, unidades: 3 },
    semana: { desde: '2026-11-16', hasta: '2026-11-22', ventas_centavos: 40100, comision_estimada_centavos: 4660 },
    pago_semana: { monto_centavos: null, fecha_programada: '2026-11-25' },
    pendiente: { comision_por_liquidar_centavos: 52501 },
  };
  consulta.mockImplementation((recurso: string) => ({ datos: recurso === 'dashboard' ? { actualidad: datos, top_productos: [] } : { items: [] } }));
  render(createElement(PantallaInicio));
}

it('separa las ventas de hoy y de la semana, el próximo depósito y los últimos 30 días', () => {
  montar('2026-11-21', 5000);
  const hoy = within(screen.getByRole('article', { name: 'Ventas de hoy' }));
  expect(hoy.getByText('$50.00')).toBeTruthy();
  expect(hoy.getByText('2 pedidos · 3 productos')).toBeTruthy();
  expect(hoy.getByText('Comisión estimada $8.14')).toBeTruthy();
  const semana = within(screen.getByRole('article', { name: 'Ventas de la semana' }));
  expect(semana.getByText('$401.00')).toBeTruthy();
  expect(semana.getByText('16 nov – 22 nov')).toBeTruthy();
  const pago = within(screen.getByRole('article', { name: 'Próximo pago' }));
  expect(pago.getByText('Por confirmar').tagName).toBe('STRONG');
  expect(pago.getByText(/Pendiente de liquidar \$525\.01/)).toBeTruthy();
  expect(pago.getByText(/miércoles 25 de noviembre/)).toBeTruthy();
  expect(screen.getByText('Últimos 30 días')).toBeTruthy();
});

it('identifica una copia anterior por su fecha real y conserva desconocido el importe ausente', () => {
  montar('2026-11-20', null);
  expect(screen.queryByRole('heading', { name: 'Ventas de hoy' })).toBeNull();
  const viernes = within(screen.getByRole('article', { name: 'Ventas del 20 nov' }));
  expect(viernes.getByText('—')).toBeTruthy();
  expect(viernes.queryByText('$0.00')).toBeNull();
  expect(screen.getByText(/Copia del 20 nov/)).toBeTruthy();
});

it('al reabrir la ventana al día siguiente, identifica el corte anterior y mantiene los ceros reales', () => {
  montar('2026-11-21', 0);
  expect(within(screen.getByRole('article', { name: 'Ventas de hoy' })).getByText('$0.00')).toBeTruthy();
  fijarReloj(() => epochDeFecha('2026-11-22', 1));
  fireEvent.focus(window);
  expect(screen.queryByRole('heading', { name: 'Ventas de hoy' })).toBeNull();
  expect(within(screen.getByRole('article', { name: 'Ventas del 21 nov' })).getByText('$0.00')).toBeTruthy();
});
