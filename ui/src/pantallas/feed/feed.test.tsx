import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { VideoCatalogo } from '@/contrato';
import { cargarFeed, prendasDeVideo } from './cuenta';
import { PantallaFeed } from './PantallaFeed';

const id = '7100000000000000001';
const video = { content_id: id, descripcion: 'Publicación de prueba', publicacion: 'publico', origen: 'display_y_ventas',
  ventas: { content_id: id }, muestras_vinculadas: [] } as unknown as VideoCatalogo;
const permiso = { conectada: true, estado: 'conectada', scopes: ['video.list'], ultima_sync: { estado: 'ok', completa: true, at: 100 }, usuario: { username: 'cuenta_de_prueba' } };
const signal = () => new AbortController().signal;
function respuestas(rutas: Record<string, unknown>) {
  const get = vi.fn(async (ruta: string) => {
    const key = ruta.split('?')[0]!;
    return key in rutas ? new Response(JSON.stringify(rutas[key]), { status: 200 }) : new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', get); return get;
}
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  window.history.replaceState(null, '', '#/inicio');
});

it('no solicita el catálogo sin el permiso de lectura vigente, ni admite copias del teléfono', async () => {
  const get = respuestas({ '/api/display/estado': { ...permiso, estado: 'reautorizar' } });
  expect((await cargarFeed(signal())).estado).toBe('conectar'); expect(get).toHaveBeenCalledTimes(1);
  get.mockResolvedValue(new Response(JSON.stringify(permiso), { headers: { 'X-CH-Fuente': 'copia' } }));
  await expect(cargarFeed(signal())).rejects.toThrow();
});

it('solo reproduce IDs públicos de Display cuando la identidad coincide con Shop', async () => {
  const cat = { display: { misma_cuenta: false }, items: [video, { ...video, publicacion: 'no_confirmado' }, { ...video, origen: 'ventas' }, { ...video, content_id: '../privado' }] };
  respuestas({ '/api/display/estado': permiso, '/api/catalogo/videos': cat });
  expect((await cargarFeed(signal())).estado).toBe('cuenta'); cat.display.misma_cuenta = true;
  expect(await cargarFeed(signal())).toMatchObject({ estado: 'listo', videos: [video] });
});

it('rechaza ventas de otro video y una muestra que no corresponde al enlace', async () => {
  respuestas({ ['/api/catalogo/videos/' + id]: { video: { ...video, muestras_vinculadas: ['17'] }, ventas: { video: { content_id: '99' }, productos: [{ product_id: '12' }] } },
    '/api/muestras/17': { muestra: { application_id: '18', producto: { product_id: '15' } } } });
  expect(await prendasDeVideo(video, signal())).toEqual([]);
});

it('un enlace profundo ajeno al catálogo nunca instancia el reproductor ni pide detalle', async () => {
  const get = respuestas({ '/api/display/estado': permiso, '/api/catalogo/videos': { display: { misma_cuenta: true }, items: [video] } });
  const feedVideo = vi.fn(); vi.stubGlobal('CreatorHubAndroid', { feedVideo });
  window.history.replaceState(null, '', '#/inicio?video=999');
  try {
    render(<PantallaFeed />); await screen.findByText('Video no disponible');
    expect(feedVideo).not.toHaveBeenCalled(); expect(get).toHaveBeenCalledTimes(2);
  } finally { cleanup(); window.history.replaceState(null, '', '#/inicio'); }
});

it('al tocar un producto oculta y pausa el reproductor nativo, luego recupera el mismo clip', async () => {
  const prenda = { product_id: '17', titulo: 'Prenda de prueba', tienda_nombre: 'Tienda de prueba' };
  respuestas({ '/api/display/estado': permiso, '/api/catalogo/videos': { display: { misma_cuenta: true }, items: [video] },
    ['/api/catalogo/videos/' + id]: { video, ventas: { video, productos: [prenda] } }, '/api/productos/17': { product_id: '17', ficha: null } });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ordenes: Array<{ id: string; accion: string; play?: boolean; segundo?: number }> = [];
  vi.stubGlobal('CreatorHubAndroid', { feedVideo: (m: string) => ordenes.push(JSON.parse(m)) });
  await act(async () => { render(<PantallaFeed />); });
  const entrada = await screen.findByRole('link', { name: 'Ver en CUTGC: Publicación de prueba' });
  expect(entrada.getAttribute('href')).toBe('#/inicio?video=' + id);
  expect(ordenes).toEqual([]);
  fireEvent.click(entrada);
  await screen.findByText('Prenda de prueba', {}, { timeout: 4000 });
  const boton = screen.getByRole('button', { name: 'Prenda de prueba' });
  expect(document.querySelector('iframe')).toBeNull();
  fireEvent.click(boton); await screen.findByRole('dialog');
  expect(ordenes.at(-1)).toEqual({ id, accion: 'ocultar' });
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(ordenes.at(-1)).toMatchObject({ id, accion: 'mostrar', play: true }));
  expect(ordenes.filter(o => o.accion === 'cerrar')).toHaveLength(0);
  fireEvent(window, new CustomEvent('creatorhub-feed-player', { detail: { id, estado: 'tiempo', segundo: 8.75 } }));
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(ordenes.at(-1)).toMatchObject({ id, accion: 'mostrar', segundo: 8.75 }));
});

it('mantiene los destinos del estudio disponibles sin autorizar TikTok', async () => {
  respuestas({ '/api/display/estado': { ...permiso, conectada: false } });
  render(<PantallaFeed />);
  expect(screen.getByRole('heading', { name: 'Hoy', level: 1 })).toBeTruthy();
  for (const [nombre, destino] of [
    ['Publicar video', '#/videos/publicar'], ['Plan de prendas', '#/muestras/plan'], ['Agenda', '#/muestras/agenda'],
  ] as const) {
    expect(screen.getByRole('link', { name: nombre }).getAttribute('href')).toBe(destino);
  }
  expect((await screen.findByRole('link', { name: 'Revisar conexión de TikTok' })).getAttribute('href')).toBe('#/ajustes/metricas');
  expect(document.querySelector('[data-ventana-feed]')).toBeNull();
});

it('vuelve de un enlace directo a la portada sin recargar los permisos', async () => {
  const get = respuestas({ '/api/display/estado': permiso, '/api/catalogo/videos': { display: { misma_cuenta: true }, items: [] } });
  window.history.replaceState(null, '', '#/inicio?video=999');
  render(<PantallaFeed />);
  await screen.findByText('Video no disponible');
  fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
  await screen.findByRole('heading', { name: 'Hoy', level: 1 });
  expect(window.location.hash).toBe('#/inicio');
  expect(get).toHaveBeenCalledTimes(2);
});

it('ofrece reintento si el servidor responde JSON sin las claves de permiso', async () => {
  const get = respuestas({ '/api/display/estado': {} });
  render(<PantallaFeed />);
  expect(await screen.findByText('No pudimos cargar tus videos')).toBeTruthy();
  get.mockResolvedValueOnce(new Response(JSON.stringify(permiso)));
  get.mockResolvedValueOnce(new Response(JSON.stringify({ display: { misma_cuenta: true }, items: [] })));
  fireEvent.click(screen.getByRole('button', {name: 'Actualizar'}));
  expect(await screen.findByText('Aún no hay videos públicos')).toBeTruthy();
});
