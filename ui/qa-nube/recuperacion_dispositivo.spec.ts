import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DispositivoNativo } from '../src/pantallas/ajustes/DispositivoNativo';

const pedir = vi.hoisted(() => vi.fn());
vi.mock('../src/nube/servicio', () => ({ fetchCorte: pedir }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('recupera solo el cambio elegido en el espacio que se mostró al usuario', async () => {
  const scope = 'b'.repeat(64);
  const lista = { scope, cuenta: 'Tienda Norte', total: 2, items: [
    { id: 'uno', tipo: 'nota.crear', texto: 'Tela' }, { id: 'dos', tipo: 'plan.crear', texto: 'Publicar' },
  ] };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ native_client: true, platform: 'windows',
    authenticated: true, connected: true, offline: false, legacy_pending_count: 2 })));
  pedir.mockImplementationOnce(async () => Response.json(lista))
    .mockImplementationOnce(async () => Response.json({ ...lista, total: 1, items: lista.items.slice(0, 1) }));
  render(createElement(DispositivoNativo));
  fireEvent.click(await screen.findByRole('button', { name: 'Revisar cambios' }));
  const selector = await screen.findByRole('combobox', { name: 'Cambio guardado' });
  const aplicar = screen.getByRole('button', { name: 'Recuperar en esta cuenta' });
  expect((aplicar as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/Tienda Norte/)).toBeTruthy();
  fireEvent.change(selector, { target: { value: 'dos' } });
  fireEvent.click(aplicar);
  await waitFor(() => expect(screen.queryByRole('option', { name: /Publicar/ })).toBeNull());
  expect(pedir.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
    { review_pending: true }, { review_pending: true, confirm: true, scope, pending_ids: ['dos'] },
  ]);
});
