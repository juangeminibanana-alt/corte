import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { navegar } from '@/app';
import { abrirExterno, abrirPublicacionTikTok } from '@/plataforma';
import { fijarEspacioVerificado } from '../src/nube/entorno';
import { fetchCorte } from '../src/nube/servicio';
import { BuscarVideosPorId, VideosCreadores } from '../src/pantallas/productos/VideosCreadores';

vi.mock('@/app', async original => ({ ...await original<typeof import('@/app')>(), navegar: vi.fn() }));
vi.mock('@/plataforma', async original => ({
  ...await original<typeof import('@/plataforma')>(), abrirExterno: vi.fn(), abrirPublicacionTikTok: vi.fn(),
}));
vi.mock('../src/nube/servicio', () => ({ fetchCorte: vi.fn() }));

const id = '1730000000000000001';
const otroId = '1730000000000000002';
const base = '/api/productos/' + id + '/videos-creadores';
const scope = 'a'.repeat(64);
const video = (idVideo: string, autor: string, portada: string | null = null) => ({
  id: idVideo, autor, descripcion: 'Video de ' + autor, vistas: 101, portada,
  url: 'https://www.tiktok.com/@' + autor + '/video/' + idVideo,
});
const uno = video('7201234567890000001', 'uno');
const dos = video('7201234567890000002', 'dos');
const pagina = (n: number, videos: typeof uno[], hayMas = false, total = videos.length) => Response.json({
  estado: 'disponible', total, pagina: n, hay_mas: hayMas, videos,
});
const pulsar = (nombre: string | RegExp) => fireEvent.click(screen.getByRole('button', { name: nombre }));

beforeEach(() => {
  fijarEspacioVerificado(scope);
  vi.mocked(abrirExterno).mockResolvedValue(true);
  vi.mocked(abrirPublicacionTikTok).mockResolvedValue(true);
});
afterEach(() => { cleanup(); fijarEspacioVerificado(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('abre la ficha oficial de México en el primer toque sin consultar los videos', () => {
  render(createElement(VideosCreadores, { id }));
  pulsar('Ver ficha en TikTok');
  expect(abrirExterno).toHaveBeenCalledWith('https://shop.tiktok.com/mx/pdp/' + id);
  expect(fetchCorte).not.toHaveBeenCalled();
});

it('consulta bajo demanda, conserva las tarjetas al fallar la página siguiente y abre el video elegido', async () => {
  vi.mocked(fetchCorte)
    .mockResolvedValueOnce(pagina(1, [uno], true, 2))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(pagina(2, [uno, dos], false, 2));
  render(createElement(VideosCreadores, { id }));
  pulsar('Ver videos');
  const lista = await screen.findByRole('list', { name: 'Publicaciones de creadores en TikTok' });
  expect(fetchCorte).toHaveBeenCalledWith(base + '?pagina=1', expect.objectContaining({
    credentials: 'same-origin', cache: 'no-store', headers: expect.objectContaining({ 'X-Corte-Cache-Scope': scope }),
  }));
  pulsar('Ver más');
  await screen.findByRole('alert');
  expect(within(lista).getAllByRole('button')).toHaveLength(1);
  pulsar('Reintentar');
  const segundo = await screen.findByRole('button', { name: /Ver video · dos/ });
  expect(vi.mocked(fetchCorte).mock.calls.map(c => c[0])).toEqual([base + '?pagina=1', base + '?pagina=2', base + '?pagina=2']);
  expect(within(lista).getAllByRole('button')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Ver más' })).toBeNull();
  const primero = within(lista).getByRole('button', { name: /Ver video · uno/ });
  primero.focus();
  fireEvent.keyDown(primero, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(segundo);
  pulsar(/Ver video · dos/);
  expect(await screen.findByRole('dialog', { name: 'dos' })).toBeTruthy();
  pulsar('Ver en TikTok');
  expect(abrirPublicacionTikTok).toHaveBeenCalledWith(dos.id, dos.url);
});

it('distingue una lista vacía del estado de acceso de la cuenta', async () => {
  vi.mocked(fetchCorte).mockResolvedValueOnce(pagina(1, []))
    .mockResolvedValueOnce(Response.json({ estado: 'sin_permiso', total: null, pagina: 1, hay_mas: false, videos: [] }));
  const vista = render(createElement(VideosCreadores, { id }));
  pulsar('Ver videos');
  expect(await screen.findByRole('heading', { name: 'Videos autorizados por la tienda (0)' })).toBeTruthy();
  vista.rerender(createElement(VideosCreadores, { id: otroId }));
  pulsar('Ver videos');
  expect(await screen.findByText(/no concedió a CUTGC el permiso/)).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Videos autorizados por la tienda (0)' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Ver ficha en TikTok' })).toBeTruthy();
  pulsar('Revisar permisos en TikTok for Business');
  expect(abrirExterno).toHaveBeenCalledWith('https://business-api.tiktok.com/portal/docs?id=1822001168512129');
  vi.mocked(fetchCorte).mockResolvedValueOnce(pagina(1, [dos]));
  pulsar('Volver a comprobar');
  expect(await screen.findByRole('button', { name: /Ver video · dos/ })).toBeTruthy();
});

it('ofrece el flujo real de conexión de TikTok Business y la documentación oficial para autorizar la tienda', async () => {
  for (const estado of ['conectar_business', 'falta_tienda']) {
    vi.mocked(fetchCorte).mockResolvedValueOnce(Response.json({ estado, total: null, pagina: 1, hay_mas: false, videos: [] }));
  }
  const vista = render(createElement(VideosCreadores, { id }));
  pulsar('Ver videos');
  expect((await screen.findByRole('link', { name: 'Conectar TikTok for Business' })).getAttribute('href')).toBe('#/tendencias?conexion=1');
  vista.rerender(createElement(VideosCreadores, { id: otroId }));
  pulsar('Ver videos');
  fireEvent.click(await screen.findByRole('button', { name: 'Cómo autorizar esta tienda' }));
  expect(abrirExterno).toHaveBeenCalledWith('https://ads.tiktok.com/resources/help/article/how-to-request-gmv-max-authorization-for-tiktok-accounts?lang=es');
  expect(screen.queryByText(/\(0\)/)).toBeNull();
});

it('muestra videos con nombre de pantalla y reproductor oficial, incluso cuando el total es desconocido', async () => {
  const url = 'https://www.tiktok.com/player/v1/' + uno.id;
  vi.mocked(fetchCorte).mockResolvedValueOnce(Response.json({ estado: 'disponible', total: null, pagina: 1, hay_mas: false,
    videos: [{ ...uno, autor: 'Taller Uno', url }] }));
  render(createElement(VideosCreadores, { id }));
  pulsar('Ver videos');
  fireEvent.click(await screen.findByRole('button', { name: /Ver video · Taller Uno/ }));
  expect(await screen.findByRole('button', { name: 'Reproducir aquí' })).toBeTruthy();
  pulsar('Ver en TikTok');
  expect(abrirExterno).toHaveBeenCalledWith(url);
  expect(screen.getByRole('heading', { name: 'Videos autorizados por la tienda' })).toBeTruthy();
});

it('descarta la respuesta anterior al abrir otra ficha y pide la nueva únicamente tras pulsar', async () => {
  let entregar!: (respuesta: Response) => void;
  vi.mocked(fetchCorte).mockReturnValueOnce(new Promise(r => { entregar = r; }));
  const vista = render(createElement(VideosCreadores, { id }));
  pulsar('Ver videos');
  vista.rerender(createElement(VideosCreadores, { id: otroId }));
  expect(vi.mocked(fetchCorte).mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => { entregar(pagina(1, [uno])); });
  expect(screen.queryByRole('list')).toBeNull();
  expect(fetchCorte).toHaveBeenCalledOnce();
  pulsar('Ver ficha en TikTok');
  expect(abrirExterno).toHaveBeenCalledWith('https://shop.tiktok.com/mx/pdp/' + otroId);
});

it('carga las portadas privadas con la misma cuenta, ignora enlaces de imagen externos y libera el blob', async () => {
  const portada = base + '/' + uno.id + '/portada?pagina=1';
  vi.mocked(fetchCorte).mockResolvedValueOnce(pagina(1, [
    { ...uno, portada }, { ...dos, portada: 'https://example.org/portada.jpg' },
  ]));
  const pedir = vi.fn().mockResolvedValue(new Response('xyz', { headers: { 'Content-Type': 'image/jpeg' } }));
  vi.stubGlobal('fetch', pedir);
  vi.stubGlobal('IntersectionObserver', undefined);
  const crear = vi.fn(() => 'blob:portada-de-prueba');
  const liberar = vi.fn();
  class URLConPruebas extends URL { static override createObjectURL = crear; static override revokeObjectURL = liberar; }
  vi.stubGlobal('URL', URLConPruebas);
  const vista = render(createElement(VideosCreadores, { id }));
  pulsar('Ver videos');
  await waitFor(() => expect(vista.container.querySelector('img')?.getAttribute('src')).toBe('blob:portada-de-prueba'));
  expect(pedir).toHaveBeenCalledOnce();
  expect(pedir).toHaveBeenCalledWith(portada, expect.objectContaining({ credentials: 'same-origin', cache: 'no-store',
    headers: { 'X-Corte-Cache-Scope': scope } }));
  vista.unmount();
  expect(liberar).toHaveBeenCalledWith('blob:portada-de-prueba');
});

it('rechaza identificadores inválidos y conserva los 19 dígitos de un producto ajeno al abrirlo', () => {
  render(createElement(BuscarVideosPorId));
  fireEvent.click(screen.getByText('Consultar videos por ID de producto'));
  const campo = screen.getByLabelText('ID de producto');
  fireEvent.change(campo, { target: { value: '12abc' } });
  pulsar('Abrir ficha');
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(navegar).not.toHaveBeenCalled();
  fireEvent.change(campo, { target: { value: id } });
  pulsar('Abrir ficha');
  expect(navegar).toHaveBeenCalledWith('/productos/' + id + '?vista=videos-creadores');
  expect(fetchCorte).not.toHaveBeenCalled();
});
