import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ErrorHub } from '../src/datos/errores';
import { fijarClienteNativo, fijarModoNube } from '../src/nube/entorno';
import { ContextoCreador, enEspera } from '../src/nube/espacioCreador';
import { SeccionMetricas } from '../src/pantallas/ajustes/SeccionMetricas';
import { ahoraS } from '../src/dominio';

const m = vi.hoisted(() => ({
  conectar: vi.fn(), abrir: vi.fn(), leer: vi.fn(), refrescar: vi.fn(), sincronizar: vi.fn(),
}));
vi.mock('@/app', async real => ({ ...await real<typeof import('@/app')>(), usePlataforma: () => 'android' }));
vi.mock('@/datos', async real => {
  const datos = await real<typeof import('@/datos')>();
  return {
    ...datos, hub: { ...datos.hub, displayConectar: m.conectar },
    useConsulta: m.leer, useSesion: () => ({ datos: { modo: 'real' } }),
    useSync: () => ({ puede: true, estado: {}, sincronizar: m.sincronizar }),
  };
});
vi.mock('@/plataforma', async real => ({ ...await real<typeof import('@/plataforma')>(), abrirExterno: m.abrir }));

const oficial = 'https://www.tiktok.com/v2/auth/authorize/?state=intento-local';
const display = { estado: 'sin_conectar', configurada: true, conectada: false, usuario: null, scopes: [], scopes_faltantes: [],
  conexion_pendiente: null, ultimo_error: null, ultima_sync: null, conectada_at: null };
function montar() {
  return render(createElement(ContextoCreador.Provider, { value: { ...enEspera, metricas: true } }, createElement(SeccionMetricas)));
}
beforeEach(() => {
  vi.resetAllMocks(); fijarModoNube(true); fijarClienteNativo(true);
  m.leer.mockImplementation(() => ({ datos: display, refrescar: m.refrescar }));
  m.conectar.mockResolvedValue({ url: oficial, abierto: false, expira_at: ahoraS() + 600 });
});
afterEach(() => { cleanup(); fijarModoNube(false); fijarClienteNativo(false); });

it('avisa si Android no abre TikTok y reabre el mismo intento tras dos pulsaciones', async () => {
  m.abrir.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  montar();
  const boton = screen.getByRole('button', { name: 'Conectar con TikTok' });
  await act(async () => { boton.click(); boton.click(); });
  expect(m.conectar).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/No pudimos abrir tu navegador/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copiar enlace' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir TikTok otra vez' }));
  await waitFor(() => expect(m.abrir).toHaveBeenCalledTimes(2));
  expect(m.abrir.mock.calls.map(a => a[0])).toEqual([oficial, oficial]);
  expect(m.conectar).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByText(/No pudimos abrir tu navegador/)).toBeNull());
  fireEvent(window, new Event('creatorhub-reanudar'));
  expect(m.refrescar).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Dejar de esperar' }));
  expect(screen.queryByRole('button', { name: 'Abrir TikTok otra vez' })).toBeNull();
  expect(screen.queryByText(/enlace para autorizar venció/)).toBeNull();
});

it('conserva la reapertura si se renueva un permiso de una cuenta ya conectada', async () => {
  m.leer.mockReturnValue({ datos: { ...display, conectada: true, estado: 'conectada', scopes_faltantes: ['video.list'], conectada_at: ahoraS() - 300 },
    refrescar: m.refrescar });
  m.abrir.mockResolvedValue(false);
  montar(); fireEvent.click(screen.getByRole('button', { name: /volver a conectar/i }));
  await screen.findByText(/No pudimos abrir tu navegador/);
  expect(screen.getByRole('button', { name: 'Abrir TikTok otra vez' })).toBeTruthy();
  expect(m.conectar).toHaveBeenCalledTimes(1);
});

it('permite recuperar video.list si TikTok lo revocó después de la autorización registrada', async () => {
  const estado = { ...display, conectada: true, estado: 'conectada', scopes: ['video.list'], conectada_at: 1000,
    ultima_sync: { at: 1050, estado: 'error', error: { codigo: 'permiso_faltante' }, videos: 0, nuevos: 0, cambiados: 0 } };
  m.leer.mockImplementation(() => ({ datos: estado, refrescar: m.refrescar }));
  m.abrir.mockResolvedValue(true);
  const app = montar();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a conectar' }));
  await screen.findByRole('button', { name: 'Abrir TikTok otra vez' });
  expect(m.conectar).toHaveBeenCalledTimes(1);
  expect(m.abrir).toHaveBeenCalledWith(oficial);
  app.unmount();
  m.leer.mockReturnValue({ datos: { ...estado, conectada_at: 1100 }, refrescar: m.refrescar });
  montar();
  expect(screen.queryByRole('button', { name: 'Volver a conectar' })).toBeNull();
});

it('un enlace que el servidor no reconoce como oficial nunca se ofrece para copiar ni reabrir', async () => {
  m.conectar.mockResolvedValue({ url: 'https://example.invalid/solicitud', expira_at: ahoraS() + 600 });
  montar();
  await act(async () => { screen.getByRole('button', { name: 'Conectar con TikTok' }).click(); });
  expect(m.abrir).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Copiar enlace' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Abrir TikTok otra vez' })).toBeNull();
});

it('muestra la causa de un rechazo al sincronizar sin credenciales de Shop y permite reintentar', async () => {
  m.leer.mockReturnValue({ datos: { ...display, conectada: true, estado: 'conectada' }, refrescar: m.refrescar });
  m.sincronizar.mockRejectedValueOnce(new ErrorHub('sin_credenciales', 'Conecta tu cuenta de TikTok para traer tus datos.', 409))
    .mockResolvedValueOnce(undefined);
  montar();
  const boton = screen.getByRole('button', { name: /sincronizar ahora/i });
  fireEvent.click(boton);
  await screen.findByText('Conecta tu cuenta de TikTok para traer tus datos.');
  fireEvent.click(boton);
  await waitFor(() => expect(screen.queryByText('Conecta tu cuenta de TikTok para traer tus datos.')).toBeNull());
  expect(m.sincronizar).toHaveBeenCalledTimes(2);
});
