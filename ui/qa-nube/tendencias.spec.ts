import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { navegar } from '../src/app/navegacion';
import { fetchCorte } from '../src/nube/servicio';
import { PantallaTendencias } from '../src/pantallas/tendencias';
import { enlaceTikTok, seleccionTendencias } from '../src/pantallas/tendencias/servicio';
import { urlPermitida } from '../src/plataforma/sistema';

vi.mock('../src/nube/servicio', () => ({ fetchCorte: vi.fn() }));
const red = vi.mocked(fetchCorte);
const ranking = '/api/tendencias/hashtags?pais=MX&dias=30';
const hashtag = { id: '739345829', nombre: 'pruebacutgc', puesto: 3, publicaciones: 0, vistas: null, paises: ['MX', 'US'] };
const video = { id: '6718335390845095173', enlace: 'https://www.tiktok.com/@creator/video/6718335390845095173', reproductor: 'https://www.tiktok.com/player/v1/6718335390845095173' };
const json = (datos: unknown, status = 200) => new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
beforeEach(() => { red.mockReset(); window.history.replaceState({}, '', '#/tendencias?vista=hashtags'); });
afterEach(cleanup);

it('abre los videos por defecto en el último día, cambia la selección y conserva el país al pasar a hashtags', async () => {
  window.history.replaceState({}, '', '#/tendencias?pais=US');
  const siguiente = { ...video, id: '6718335390845095174', enlace: 'https://www.tiktok.com/@segunda/video/6718335390845095174' };
  red.mockImplementation(async ruta => {
    if (ruta === '/api/tendencias/videos?pais=US&dias=1') return json({ fuente: 'tiktok_discovery_hashtags',
      items: [video, siguiente].map((v, i) => ({ ...v, puesto: i + 1, hashtags: ['popular'], mejor_puesto: 1 })) });
    if (ruta === '/api/tendencias/hashtags?pais=US&dias=1') return json({ items: [hashtag] });
    throw Error('Ruta inesperada');
  });
  render(createElement(PantallaTendencias));
  expect(await screen.findByRole('list', { name: 'Videos en tendencia' })).toBeTruthy();
  expect((screen.getByLabelText('Período') as HTMLSelectElement).value).toBe('1');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ver @creator' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Video siguiente' }));
  expect(await screen.findByText('2 de 2')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: '@segunda' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
  expect(screen.getByRole('button', { name: /@segunda/ }).getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(screen.getByRole('link', { name: 'Hashtags' }));
  expect(await screen.findByRole('link', { name: '#pruebacutgc' })).toBeTruthy();
  expect(red.mock.calls.map(([ruta]) => ruta)).toEqual(['/api/tendencias/videos?pais=US&dias=1', '/api/tendencias/hashtags?pais=US&dias=1']);
});

it('muestra el ranking real de la respuesta, consulta los videos del hashtag y reproduce solo al pulsar', async () => {
  red.mockImplementation(async (ruta) => {
    if (ruta === ranking) return json({ items: [hashtag] });
    if (ruta === '/api/tendencias/hashtags/739345829/videos?pais=MX&dias=30') return json({ items: [video] });
    throw Error('Ruta inesperada: ' + ruta);
  });
  render(createElement(PantallaTendencias));
  const enlace = await screen.findByRole('link', { name: '#pruebacutgc' });
  expect(screen.getByRole('table')).toBeTruthy();
  expect(screen.getByLabelText('Sin dato')).toBeTruthy();
  expect(document.querySelector('iframe')).toBeNull();
  fireEvent.click(enlace);
  await screen.findByRole('heading', { name: 'Videos de #pruebacutgc' });
  expect((await screen.findByRole('link', { name: 'Abrir video en TikTok' })).getAttribute('href')).toBe(video.enlace);
  fireEvent.click(screen.getByRole('button', { name: 'Ver @creator' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Reproducir aquí' }));
  expect((await screen.findByTitle('@creator de TikTok')).getAttribute('src')).toBe(video.reproductor + '?autoplay=1');
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
  fireEvent.click(screen.getByRole('link', { name: 'Volver al ranking' }));
  expect(await screen.findByRole('table')).toBeTruthy();
  expect(document.querySelector('iframe')).toBeNull();
  expect(red).toHaveBeenCalledTimes(2);
});

it('exige escoger un país que TikTok haya devuelto para el hashtag antes de solicitar sus videos', async () => {
  red.mockImplementation(async ruta => ruta === ranking ? json({ items: [{ ...hashtag, paises: ['JP'] }] }) : json({ items: [] }));
  render(createElement(PantallaTendencias));
  fireEvent.click(await screen.findByRole('link', { name: '#pruebacutgc' }));
  expect(await screen.findByText(/México no figura/)).toBeTruthy();
  expect(red).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('País de los videos'), { target: { value: 'JP' } });
  expect(await screen.findByText(/TikTok no devolvió videos/)).toBeTruthy();
  expect(red.mock.calls[1]?.[0]).toBe('/api/tendencias/hashtags/739345829/videos?pais=JP&dias=30');
});

it('explica la ausencia de países y evita consultar videos en un país supuesto', async () => {
  red.mockResolvedValueOnce(json({ items: [{ ...hashtag, paises: [] }] }));
  render(createElement(PantallaTendencias));
  fireEvent.click(await screen.findByRole('link', { name: '#pruebacutgc' }));
  expect(await screen.findByText(/TikTok no indicó ningún país disponible/)).toBeTruthy();
  expect(screen.queryByLabelText('País de los videos')).toBeNull();
  expect(red).toHaveBeenCalledTimes(1);
});

it('permite abrir el reproductor oficial por ID si Discovery omite sus enlaces', async () => {
  red.mockResolvedValueOnce(json({ items: [hashtag] }))
    .mockResolvedValueOnce(json({ items: [{ id: video.id, enlace: null, reproductor: null }] }));
  render(createElement(PantallaTendencias));
  fireEvent.click(await screen.findByRole('link', { name: '#pruebacutgc' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Ver Video 1' }));
  const ficha = await screen.findByRole('dialog');
  const reproducir = within(ficha).getByRole('button', { name: 'Reproducir aquí' });
  expect(document.querySelector('iframe')).toBeNull();
  expect((within(ficha).getByRole('link', { name: 'Abrir video en TikTok' }) as HTMLAnchorElement).href).toContain(video.id);
  fireEvent.click(reproducir);
  expect((await screen.findByTitle('Video 1 de TikTok')).getAttribute('src')).toBe(video.reproductor + '?autoplay=1');
});

it('descarta una respuesta tardía al cambiar de país y abre los períodos admitidos', async () => {
  let resolver!: (r: Response) => void;
  red.mockImplementation((ruta) => ruta === ranking ? new Promise(r => { resolver = r; }) :
    Promise.resolve(json({ items: [{ ...hashtag, nombre: 'reciente' }] })));
  render(createElement(PantallaTendencias));
  await screen.findByText('Consultando hashtags…');
  fireEvent.change(screen.getByLabelText('País del ranking'), { target: { value: 'US' } });
  expect(await screen.findByRole('link', { name: '#reciente' })).toBeTruthy();
  await act(async () => resolver(json({ items: [hashtag] })));
  expect(screen.queryByRole('link', { name: '#pruebacutgc' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Período'), { target: { value: '120' } });
  await waitFor(() => expect(red.mock.calls.map(([r]) => r)).toContain('/api/tendencias/hashtags?pais=US&dias=120'));
  expect(seleccionTendencias(new URLSearchParams('dias=90')).dias).toBe('1');
});

it.each([
  [503, 'tendencias_sin_configurar', true], [403, 'sin_permiso_tiktok', true], [409, 'reautorizar_tiktok', true],
  [409, 'anunciante_pendiente', true], [429, 'limite', false],
])('distingue la respuesta %s %s y admite reintentar', async (http, codigo, conexion) => {
  red.mockResolvedValueOnce(json({ error: { codigo, mensaje: 'Respuesta del servidor' } }, Number(http))).mockResolvedValueOnce(json({ items: [] }));
  render(createElement(PantallaTendencias));
  await screen.findByText('Respuesta del servidor');
  expect(Boolean(screen.queryByRole('link', { name: 'Conectar cuenta de anunciante' }))).toBe(conexion);
  fireEvent.click(screen.getByRole('button', { name: 'Volver a consultar' }));
  expect(await screen.findByText(/TikTok no devolvió hashtags/)).toBeTruthy();
});

it('identifica servicio ausente y rechaza enlaces ajenos', async () => {
  red.mockResolvedValueOnce(new Response('<html></html>'));
  render(createElement(PantallaTendencias));
  expect(await screen.findByText(/servicio de tendencias de CUTGC no está disponible/)).toBeTruthy();
  expect(enlaceTikTok('https://www.tiktok.com.example.org/player/v1/123')).toBeNull();
  expect(enlaceTikTok('javascript:alert(1)')).toBeNull();
});

it('permite abrir fuera de CUTGC únicamente la dirección de conexión de Tendencias del propio sitio', () => {
  const conexion = __ORIGEN_SERVICIO__ + '/conexion/tendencias';
  expect(urlPermitida(conexion)).toBe(true);
  for (const valor of [conexion + '?destino=otro', conexion + '#a', conexion + '/', conexion.replace('https:', 'http:'),
    conexion.replace('/conexion/tendencias', '/conectar-dispositivo'), conexion.replace('/conexion/', '.example.org/conexion/')]) {
    expect(urlPermitida(valor)).toBe(false);
  }
});

it.each([
  () => new Response('<html>Not Found</html>', { status: 404 }),
  () => json({ error: { codigo: 'no_encontrado', mensaje: 'Ruta no encontrada.' } }, 404),
])('identifica el 404 de CUTGC y permite distinguir un ranking vacío al reintentar', async respuesta => {
  red.mockResolvedValueOnce(respuesta()).mockResolvedValueOnce(json({ items: [] }));
  render(createElement(PantallaTendencias));
  expect((await screen.findByRole('alert')).textContent).toContain('El servidor de CUTGC no encontró esta consulta (404).');
  expect(screen.queryByText(/TikTok no devolvió hashtags/)).toBeNull();
  expect(screen.queryByRole('link', { name: 'Conectar cuenta de anunciante' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a consultar' }));
  expect(await screen.findByText(/TikTok no devolvió hashtags/)).toBeTruthy();
});

it('permite elegir el anunciante autorizado por CUTGC', async () => {
  const estado = { configurado: true, conectado: false, anunciante_id: null, anunciantes: ['123', '456'], requiere_seleccion: true };
  red.mockImplementation(async (ruta, init) => {
    if (ruta.endsWith('/estado')) return json(estado);
    expect(ruta).toBe('/api/tendencias/conexion/elegir'); expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ advertiser_id: '456' });
    return json({ ...estado, conectado: true, anunciante_id: '456', requiere_seleccion: false });
  });
  navegar('/tendencias?conexion=1');
  render(createElement(PantallaTendencias));
  fireEvent.change(await screen.findByLabelText('Cuenta de anunciante'), { target: { value: '456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Usar esta cuenta' }));
  expect(await screen.findByText(/Cuenta de anunciante conectada/)).toBeTruthy();
});

it('la conexión pide autorización al servidor y bloquea un destino fuera de TikTok', async () => {
  const estado = { configurado: true, conectado: false, anunciante_id: null, anunciantes: [], requiere_seleccion: false };
  red.mockResolvedValueOnce(json(estado)).mockResolvedValueOnce(json({ url: 'https://example.org/authorize' }));
  navegar('/tendencias?conexion=1');
  render(createElement(PantallaTendencias));
  expect(await screen.findByText('En TikTok, elige la cuenta de anunciante y concede el permiso Discovery.')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Autorizar en TikTok' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/dirección de autorización no válida/);
  expect(red.mock.calls[1]?.[0]).toBe('/api/tendencias/conexion/autorizar');
  expect(red.mock.calls[1]?.[1]?.method).toBe('POST');
});

it('carga las fichas visibles, distingue una portada ausente y respeta los ceros del proveedor', async () => {
  window.history.replaceState({}, '', '#/tendencias');
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(notificar: IntersectionObserverCallback) { callbacks.push(notificar); }
    observe() {} disconnect() {}
  });
  const rankingVideos = '/api/tendencias/videos?pais=MX&dias=1';
  const segunda = { ...video, id: '6718335390845095174', enlace: 'https://www.tiktok.com/@segunda/video/6718335390845095174' };
  const filas = [video, segunda].map((v, i) => ({ ...v, puesto: i + 1, mejor_puesto: 1, hashtags: ['popular'],
    portada_url: '/api/tendencias/videos/' + v.id + '/portada' }));
  red.mockImplementation(async ruta => {
    if (ruta === rankingVideos) return json({ fuente: 'tiktok_discovery_hashtags', actualizado_at: 1795499000, items: filas });
    if (ruta.endsWith(segunda.id + '/ficha')) return json({ portada_url: null, titulo: null, autor: null });
    return json({ titulo: 'La receta de temporada', autor: 'creator', portada_url: filas[0]!.portada_url, vistas: 1650, likes: 0, publicado_at: 1795499000 });
  });
  try {
    render(createElement(PantallaTendencias));
    await screen.findByRole('list', { name: 'Videos en tendencia' });
    expect(red).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(callbacks.length).toBeGreaterThanOrEqual(2));
    const notificar = (indice: number) => callbacks[indice]!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    await act(async () => notificar(0));
    const tarjeta = (await screen.findByRole('button', { name: 'Ver La receta de temporada' })).closest('li')!;
    expect(tarjeta.querySelector('img')?.getAttribute('src')).toBe(filas[0]!.portada_url);
    expect(within(tarjeta).getByText('0 Me gusta')).toBeTruthy();
    expect(within(tarjeta).getByText('@creator')).toBeTruthy();
    expect(tarjeta.querySelector('time')).toBeTruthy();
    expect(red).toHaveBeenCalledTimes(2);
    await act(async () => notificar(1));
    const sinFoto = screen.getByRole('button', { name: 'Ver @segunda' }).closest('li')!;
    expect(within(sinFoto).getByText('Sin portada')).toBeTruthy();
    expect(sinFoto.querySelector('img')).toBeNull();
    expect(sinFoto.querySelector('time')).toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

it('reconsulta sólo al volver después de cinco minutos y conserva el video abierto si cambia de puesto', async () => {
  window.history.replaceState({}, '', '#/tendencias');
  const segunda = { ...video, id: '6718335390845095174', enlace: 'https://www.tiktok.com/@segunda/video/6718335390845095174' };
  const lote = (videos: typeof video[]) => json({ fuente: 'tiktok_discovery_hashtags',
    items: videos.map((v, i) => ({ ...v, puesto: i + 1, mejor_puesto: 1, hashtags: ['popular'] })) });
  red.mockResolvedValueOnce(lote([video, segunda])).mockResolvedValueOnce(lote([segunda, video]));
  const reloj = vi.spyOn(Date, 'now');
  const base = Date.now();
  try {
    render(createElement(PantallaTendencias));
    fireEvent.click(await screen.findByRole('button', { name: 'Ver @segunda' }));
    await screen.findByRole('dialog', { name: '@segunda' });
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    reloj.mockReturnValue(base + 310_000);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(red).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(red).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('dialog', { name: '@segunda' })).toBeTruthy();
    expect(screen.getByText('1 de 2')).toBeTruthy();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(red).toHaveBeenCalledTimes(2);
  } finally {
    Reflect.deleteProperty(document, 'hidden');
    reloj.mockRestore();
  }
});
