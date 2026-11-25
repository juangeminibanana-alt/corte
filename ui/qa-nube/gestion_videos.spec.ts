import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GestionVideosNube } from '../src/pantallas/ajustes/GestionVideosNube';

const { obtener, pedir, abrir } = vi.hoisted(() => ({ obtener: vi.fn(), pedir: vi.fn(), abrir: vi.fn() }));
vi.mock('../src/datos/transporte', () => ({ obtenerTransporte: async () => ({ obtener, pedir }) }));
vi.mock('../src/nube/entorno', async (original) => ({
  ...await original<typeof import('../src/nube/entorno')>(), abrirAutorizacionNube: abrir,
}));

const scope = 'b'.repeat(64);
const lectura = { estado: 'conectada', conectada: true, usuario: { username: 'demo' }, scopes: ['video.list'] };
const url = 'https://www.tiktok.com/v2/auth/authorize/?state=prueba';
let estado: Record<string, unknown>;
beforeEach(() => {
  estado = { ...lectura };
  obtener.mockImplementation(async (ruta) => {
    if (ruta === '/api/cloud/session') return { cache_scope: scope };
    if (ruta === '/api/display/estado') return estado;
    throw new Error('Ruta inesperada');
  });
  pedir.mockResolvedValue({ url, expira_at: 123, abierto: false });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('solicita el permiso opcional sólo al pulsar y no confunde la URL con autorización concedida', async () => {
  render(createElement(GestionVideosNube));
  const boton = await screen.findByRole('button', { name: 'Autorizar gestión en TikTok' });
  fireEvent(window, new Event('focus'));
  await waitFor(() => expect((boton as HTMLButtonElement).disabled).toBe(false));
  expect(pedir).not.toHaveBeenCalled();
  fireEvent.click(boton);
  await waitFor(() => expect(abrir).toHaveBeenCalledExactlyOnceWith(url));
  expect(pedir).toHaveBeenCalledExactlyOnceWith('POST', '/api/display/autorizar-gestion', { confirmar: true }, scope);
  expect(screen.getByText('Sin conceder')).toBeTruthy();
  estado = { ...lectura, video_manage_concedido: true };
  fireEvent(window, new Event('focus'));
  await screen.findByText('Concedido');
  expect(pedir).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Autorizar gestión en TikTok' })).toBeNull();
});

it('la lista de scopes sin el indicador verificado no basta y una comprobación fallida no muestra éxito', async () => {
  estado = { ...lectura, scopes: ['video.list', 'video.manage'] };
  render(createElement(GestionVideosNube));
  await screen.findByText('Sin conceder');
  obtener.mockRejectedValue(new Error('sin red'));
  fireEvent.click(screen.getByRole('button', { name: 'Comprobar permiso' }));
  await screen.findByText('Sin verificar');
  expect(screen.queryByText('Concedido')).toBeNull();
  expect(pedir).not.toHaveBeenCalled();
});

it('requiere la conexión de lectura y conserva su estado si TikTok rechaza iniciar la gestión', async () => {
  estado = { conectada: false, estado: 'sin_autorizar' };
  render(createElement(GestionVideosNube));
  await screen.findByText('Conecta primero las métricas de tu cuenta de TikTok.');
  expect(screen.queryByRole('button', { name: 'Autorizar gestión en TikTok' })).toBeNull();
  estado = { ...lectura, video_manage_concedido: false };
  fireEvent.click(screen.getByRole('button', { name: 'Comprobar permiso' }));
  pedir.mockRejectedValue(new Error('rechazado'));
  fireEvent.click(await screen.findByRole('button', { name: 'Autorizar gestión en TikTok' }));
  await screen.findByRole('alert');
  expect(screen.getByText('Sin conceder')).toBeTruthy();
  expect(pedir).toHaveBeenCalledTimes(1);
  expect(abrir).not.toHaveBeenCalled();
});
