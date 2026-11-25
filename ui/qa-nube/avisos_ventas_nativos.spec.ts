import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AvisosVentasNativos } from '../src/pantallas/ajustes/AvisosVentasNativos';

const pedir = vi.hoisted(() => vi.fn());
vi.mock('../src/nube/servicio', () => ({ fetchCorte: pedir }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const respuesta = (enabled: boolean): Response => Response.json({ supported: true, enabled, permission: 'concedido' });

it.each([false, true])('conserva la elección del dispositivo y solo la cambia al pulsar (Android=%s)', async (android) => {
  pedir.mockResolvedValueOnce(respuesta(true)).mockResolvedValueOnce(respuesta(false));
  render(createElement(AvisosVentasNativos, { android }));
  const control = await screen.findByRole('switch', { name: 'Una notificación por cada venta nueva' });
  expect(control.getAttribute('aria-checked')).toBe('true');
  expect(pedir).toHaveBeenCalledExactlyOnceWith('/api/native/sales_notifications', expect.objectContaining({ method: 'POST', body: '{}' }));
  fireEvent.click(control);
  await waitFor(() => expect(control.getAttribute('aria-checked')).toBe('false'));
  expect(pedir).toHaveBeenLastCalledWith('/api/native/sales_notifications', expect.objectContaining({ body: '{"enabled":false}' }));
});

it('una petición fallida conserva el estado como desconocido hasta comprobar con el dispositivo', async () => {
  pedir.mockResolvedValueOnce(respuesta(false)).mockResolvedValueOnce(Response.json({ error: { mensaje: 'Sin conexión' } }, { status: 503 })).mockResolvedValueOnce(respuesta(false));
  render(createElement(AvisosVentasNativos, { android: true }));
  fireEvent.click(await screen.findByRole('switch', { name: 'Una notificación por cada venta nueva' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Sin conexión');
  expect(screen.queryByRole('switch')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a comprobar' }));
  expect((await screen.findByRole('switch')).getAttribute('aria-checked')).toBe('false');
});
