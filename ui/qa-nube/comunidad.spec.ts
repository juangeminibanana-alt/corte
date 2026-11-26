import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fijarModoNube } from '../src/nube/entorno';
import { fetchCorte } from '../src/nube/servicio';
import { PantallaComunidad } from '../src/pantallas/comunidad/PantallaComunidad';
import { AjustesComunidad } from '../src/pantallas/comunidad/AjustesComunidad';
import * as fotos from '../src/pantallas/comunidad/fotoRespuesta';

vi.mock('../src/nube/servicio', () => ({ fetchCorte: vi.fn() }));
const red = vi.mocked(fetchCorte);
const scope = 'a'.repeat(64);
const permiso = { conectado: true, leer: true, responder: true };
const conexion = { configurado: true, conectado: true, puede_configurar: true, redirect_uri: 'https://example.org/callback' };
const estado = {
  canales: { comentarios: permiso, directos: { ...permiso, responder: false }, compradores: { conectado: false, leer: false, responder: false } },
  proveedores: { business: conexion, shop: { ...conexion, requiere_tienda: true } },
};
const json = (datos: unknown, status = 200) => new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
const elemento = (id: string, titulo: string, texto = '') => ({ id, titulo, texto });
function servidor(gestionar: (ruta: string, init: RequestInit) => Response | Promise<Response>, permisos = estado) {
  red.mockImplementation(async (ruta, init = {}) => {
    expect(init.cache).toBe('no-store');
    if (ruta === '/api/cloud/revision') return json({ cache_scope: scope });
    expect(new Headers(init.headers).get('X-Corte-Cache-Scope')).toBe(scope);
    if (ruta === '/api/comunidad/estado') return json(permisos);
    return gestionar(ruta, init);
  });
}
beforeEach(() => { red.mockReset(); fijarModoNube(true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); fijarModoNube(false); });

it('ordena videos con portada, conserva selección y borrador y actualiza solo el canal visible', async () => {
  const base = '/api/comunidad/comentarios/hilos';
  const portada = '/api/comunidad/videos/portada-firmada/portada';
  const temporizadores = vi.spyOn(window, 'setInterval');
  let version = 1, consultasDetalle = 0, consultasPrivadas = 0;
  servidor(ruta => {
    if (ruta === base) return json({ items: [
      { ...elemento('v', 'Playera azul'), fecha: 17, comentarios: 3, portada_url: portada },
      { ...elemento('u', 'Producto reciente'), fecha: 35, comentarios: 1 },
    ], cursor: null });
    if (ruta === base + '/v/mensajes') {
      consultasDetalle++;
      const original = { ...elemento('c', 'Lector', 'Mensaje conocido'), fecha: 17 };
      return json({ items: version === 1 ? [original] : [original, original, { ...elemento('n', 'Otra persona', 'Comentario nuevo'), fecha: 42 }], cursor: null });
    }
    if (ruta.endsWith('directos/hilos')) { consultasPrivadas++; return json({ items: [], cursor: null }); }
    throw Error('Ruta inesperada');
  });
  render(createElement(PantallaComunidad));
  const video = await screen.findByRole('button', { name: /Playera azul/ });
  expect(video.querySelector('img')?.getAttribute('src')).toBe(portada);
  const bandeja = within(screen.getByRole('region', { name: 'Comentarios de videos' }));
  const lista = bandeja.getByRole('list');
  expect(lista.firstElementChild?.textContent).toContain('Producto reciente');
  fireEvent.change(bandeja.getByLabelText('Ordenar por'), { target: { value: 'comentarios' } });
  expect(lista.firstElementChild?.textContent).toContain('Playera azul');
  fireEvent.click(video);
  fireEvent.click(await screen.findByRole('button', { name: 'Responder a este comentario' }));
  expect(screen.queryByRole('button', { name: 'Elegir foto' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Respuesta pública'), { target: { value: 'Borrador en edición' } });
  const detalle = screen.getByRole('region', { name: 'Comentarios del video' });
  const releer = temporizadores.mock.calls.filter(([, ms]) => ms === 15_000).at(-1)?.[0];
  if (typeof releer !== 'function') throw Error('El detalle visible no se actualiza');
  version = 2;
  await act(async () => { releer(); });
  expect(await within(detalle).findByText('Comentario nuevo')).toBeTruthy();
  expect(within(detalle).getByRole('list').children.length).toBe(2);
  expect((screen.getByLabelText('Respuesta pública') as HTMLTextAreaElement).value).toBe('Borrador en edición');
  expect(consultasPrivadas).toBe(0);
  fireEvent.click(screen.getByRole('radio', { name: 'Directos' }));
  await waitFor(() => expect(consultasPrivadas).toBe(1));
  const anteriores = consultasDetalle;
  await act(async () => { releer(); });
  expect(consultasDetalle).toBe(anteriores);
  fireEvent.click(screen.getByRole('radio', { name: 'Comentarios' }));
  expect((await screen.findByRole('textbox', { name: 'Respuesta pública' }) as HTMLTextAreaElement).value).toBe('Borrador en edición');
});

it('pagina videos y respuestas, publica una vez y conserva el canal privado en solo lectura', async () => {
  const base = '/api/comunidad/comentarios/hilos';
  const hilo = base + '/v/mensajes';
  let confirmar!: (respuesta: Response) => void;
  let envios = 0;
  servidor((ruta, init) => {
    if (ruta === base) return json({ items: [elemento('v', 'Video de ejemplo')], cursor: 'A+B' });
    if (ruta === base + '?cursor=A%2BB') return json({ items: [elemento('v', 'Video de ejemplo'), elemento('v2', 'Segundo video')], cursor: null });
    if (ruta === hilo && init.method === 'POST') {
      envios++; expect(JSON.parse(String(init.body))).toEqual({ texto: 'Respuesta de prueba', comentario_id: 'c' });
      return new Promise(resolve => { confirmar = resolve; });
    }
    if (ruta === hilo) return json({ items: [{ ...elemento('c', 'Visitante', '¿Hay talla M?'), respuestas: 1 }], cursor: null });
    if (ruta === hilo + '?comentario_id=c') return json({ items: [elemento('r', 'Persona', 'Ya llegó')], cursor: null });
    if (ruta.endsWith('directos/hilos')) return json({ items: [elemento('d', 'Conversación de ejemplo')], cursor: null });
    if (ruta.includes('/directos/hilos/d/mensajes')) return json({ items: [elemento('m', 'Visitante', 'Hola')], cursor: null });
    throw Error('Ruta inesperada');
  });
  render(createElement(PantallaComunidad));
  await screen.findByText('Video de ejemplo');
  fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
  await screen.findByText('Segundo video');
  expect(screen.getAllByText('Video de ejemplo')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Video de ejemplo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Ver respuestas (1)' }));
  await screen.findByText('Ya llegó');
  fireEvent.click(screen.getByRole('button', { name: 'Responder a este comentario' }));
  fireEvent.change(screen.getByLabelText('Respuesta pública'), { target: { value: 'Respuesta de prueba' } });
  const enviar = screen.getByRole('button', { name: 'Publicar respuesta' });
  fireEvent.click(enviar); fireEvent.click(enviar); expect(envios).toBe(1);
  confirmar(json({ ok: true }));
  await screen.findByText('Respuesta publicada.');
  fireEvent.click(screen.getByRole('radio', { name: 'Directos' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Conversación de ejemplo' }));
  await screen.findByText('Hola');
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Compradores' }));
  expect(screen.getByText('Sin conectar')).toBeTruthy();
  expect(red.mock.calls.some(([ruta]) => ruta.includes('compradores/hilos'))).toBe(false);
});

it('el cambio de cuenta elimina el hilo y descarta una lectura anterior que llegue tarde', async () => {
  let resolver!: (valor: Response) => void;
  let visitas = 0;
  servidor(ruta => {
    if (ruta.endsWith('/hilos')) {
      visitas++;
      return json({ items: [elemento('v' + visitas, 'Video de cuenta ' + visitas)], cursor: null });
    }
    return new Promise(resolve => { resolver = resolve; });
  });
  render(createElement(PantallaComunidad));
  fireEvent.click(await screen.findByRole('button', { name: 'Video de cuenta 1' }));
  await waitFor(() => expect(resolver).toBeTypeOf('function'));
  fireEvent(window, new Event('cutgc:comunidad-cuenta'));
  await screen.findByRole('button', { name: 'Video de cuenta 2' });
  resolver(json({ items: [elemento('privado', 'Anterior', 'Contenido anterior')], cursor: null }));
  expect(screen.queryByText('Contenido anterior')).toBeNull();
});

it('en escritorio abre una vez el video más reciente con comentarios y respeta Volver', async () => {
  const media = window.matchMedia('(min-width: 72rem)');
  vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ ...media, matches: true,
    addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList));
  let consultas = 0;
  servidor(ruta => {
    if (ruta.endsWith('/hilos')) { consultas++; return json({ items: [
      { ...elemento('sin', 'Video sin actividad'), fecha: 100, comentarios: 0 },
      { ...elemento('con', 'Primera conversación'), fecha: 50, comentarios: 2 },
      { ...elemento('otro', 'Video anterior'), fecha: 30, comentarios: 1 },
    ], cursor: null }); }
    if (ruta.includes('/con/')) return json({ items: [elemento('c', 'Lector', 'Pregunta inicial')], cursor: null });
    if (ruta.includes('/otro/')) return json({ items: [elemento('s', 'Otro lector', 'Otro comentario')], cursor: null });
    throw Error('Se abrió un video sin comentarios');
  });
  render(createElement(PantallaComunidad));
  await screen.findByText('Pregunta inicial');
  const panel = within(screen.getByRole('region', { name: 'Comentarios de videos' }));
  fireEvent.click(panel.getByRole('button', { name: /Video anterior/ }));
  await screen.findByText('Otro comentario');
  fireEvent.click(panel.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(consultas).toBe(2));
  expect(screen.queryByText('Pregunta inicial')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ver videos' }));
  fireEvent.click(panel.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(consultas).toBe(3));
  expect(screen.queryByRole('region', { name: 'Comentarios del video' })).toBeNull();
});

it('espacia el sondeo tras 429, respeta Retry-After y conserva la conversación y su borrador', async () => {
  const timer = vi.spyOn(window, 'setInterval');
  let ahora = Date.now(), lecturas = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => ahora);
  servidor(ruta => {
    if (ruta.endsWith('/hilos')) return json({ items: [elemento('v', 'Video de prueba')], cursor: null });
    lecturas++;
    if (lecturas === 2 || lecturas === 3) {
      return new Response(JSON.stringify({ error: { mensaje: 'Límite de TikTok' } }),
        { status: 429, headers: { 'Content-Type': 'application/json', ...(lecturas === 2 ? { 'Retry-After': '90' } : {}) } });
    }
    return json({ items: [elemento('c', 'Visitante', 'Mensaje conservado')], cursor: null });
  });
  render(createElement(PantallaComunidad));
  fireEvent.click(await screen.findByRole('button', { name: 'Video de prueba' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Responder a este comentario' }));
  fireEvent.change(screen.getByLabelText('Respuesta pública'), { target: { value: 'Texto en edición' } });
  const tick = timer.mock.calls.find(([, ms]) => ms === 15_000)?.[0];
  if (typeof tick !== 'function') throw Error('Falta el sondeo del hilo');
  await act(async () => { tick(); });
  expect(await screen.findByText(/Próxima consulta/)).toBeTruthy();
  await act(async () => { ahora += 60_000; tick(); });
  expect(lecturas).toBe(2);
  await act(async () => { ahora += 30_000; tick(); });
  expect(lecturas).toBe(3);
  await act(async () => { ahora += 119_999; tick(); });
  expect(lecturas).toBe(3);
  await act(async () => { ahora++; tick(); });
  expect(lecturas).toBe(4);
  expect(screen.queryByText(/Próxima consulta/)).toBeNull();
  expect((screen.getByLabelText('Respuesta pública') as HTMLTextAreaElement).value).toBe('Texto en edición');
});

it('permite elegir tienda y presenta la configuración solo al administrador', async () => {
  let tienda = '';
  const permisos = { ...estado, proveedores: { ...estado.proveedores, business: { ...conexion, configurado: false, conectado: false, puede_configurar: false } } };
  servidor((ruta, init) => {
    if (ruta.endsWith('/tiendas')) return json({ items: [{ id: 't1', nombre: 'Tienda de prueba', region: 'MX' }] });
    if (ruta.endsWith('/tienda')) { tienda = JSON.parse(String(init.body)).id; return json({ ok: true }); }
    throw Error('Ruta inesperada');
  }, permisos);
  render(createElement(AjustesComunidad));
  const selector = await screen.findByLabelText('Tienda para el chat');
  expect(screen.queryByText('Configurar aplicación')).toBeNull();
  fireEvent.change(selector, { target: { value: 't1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Usar esta tienda' }));
  await waitFor(() => expect(tienda).toBe('t1'));
  expect(screen.getByText('El administrador de CUTGC debe configurar esta integración.')).toBeTruthy();
});

it('muestra las fotos privadas del comentario y su respuesta y permite ampliarlas', async () => {
  const foto = '/api/comunidad/imagenes/ticket-seguro';
  servidor(ruta => {
    if (ruta.endsWith('/hilos')) return json({ items: [elemento('v', 'Video con fotos')] });
    if (ruta.endsWith('?comentario_id=c')) return json({ items: [{ ...elemento('r', 'Luz'), tipo: 'IMAGE', imagen_url: foto + '2' }] });
    return json({ items: [
      { ...elemento('c', 'Ana', 'Mira el color'), tipo: 'IMAGE', imagen_url: foto, respuestas: 1 },
      { ...elemento('otro', 'Emi'), tipo: 'IMAGE', imagen_url: 'https://otra.example/foto' },
    ] });
  });
  render(createElement(PantallaComunidad));
  fireEvent.click(await screen.findByRole('button', { name: 'Video con fotos' }));
  expect((await screen.findByAltText('Foto de Ana')).getAttribute('src')).toBe(foto);
  expect(screen.getByText('Mira el color')).toBeTruthy();
  expect(screen.getByText('Imagen del comentario no disponible.')).toBeTruthy();
  expect(screen.queryByAltText('Foto de Emi')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ampliar foto de Ana' }));
  const dialogo = await screen.findByRole('dialog', { name: 'Foto de Ana' });
  expect(within(dialogo).getByRole('img').getAttribute('src')).toBe(foto);
  fireEvent.click(within(dialogo).getByRole('button', { name: 'Cerrar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Ver respuestas (1)' }));
  const anidada = await screen.findByRole('img', { name: 'Foto de Luz' });
  expect(anidada.getAttribute('src')).toBe(foto + '2');
  fireEvent.error(anidada);
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar foto' }));
  expect(screen.getByAltText('Foto de Luz').getAttribute('src')).toBe(foto + '2');
});

it('conserva la foto por comentario y la clave de reintento, y publica foto sola tras confirmar', async () => {
  const imagen = { mime: 'image/png', base64: 'YWJj', solicitudId: '6b73bfdd-15a6-40b2-9dcb-5c37728c29c8' };
  vi.spyOn(fotos, 'prepararFoto').mockResolvedValue(imagen);
  const archivo = new File(['abc'], 'prenda.png', { type: imagen.mime });
  const envios: unknown[] = [];
  const permisos = { ...estado, canales: { ...estado.canales, comentarios: { ...permiso, responder_imagen: true } } };
  servidor((ruta, init) => {
    if (ruta.endsWith('/hilos')) return json({ items: [elemento('v', 'Video con prenda')] });
    if (ruta.endsWith('/mensajes/foto')) {
      envios.push(JSON.parse(String(init.body)));
      expect(init.method).toBe('POST');
      expect(new Headers(init.headers).get('X-CH-Hub')).toBe('1');
      return envios.length === 1 ? json({ error: { mensaje: 'No se pudo confirmar.' } }, 503) : json({ ok: true });
    }
    if (ruta.includes('?comentario_id=')) return json({ items: [] });
    return json({ items: [elemento('uno', 'Quien pregunta', '¿De qué color?'), elemento('dos', 'Otro', '¿Qué talla?')] });
  }, permisos);
  render(createElement(PantallaComunidad));
  fireEvent.click(await screen.findByRole('button', { name: 'Video con prenda' }));
  const abrir = (texto: string) => fireEvent.click(within(screen.getByText(texto).closest('li')!).getByRole('button', { name: 'Responder a este comentario' }));
  await screen.findByText('¿De qué color?');
  abrir('¿De qué color?');
  fireEvent.change(screen.getByLabelText('Respuesta pública'), { target: { value: 'Texto que quiero conservar' } });
  const elegir = () => fireEvent.change(screen.getByLabelText('Foto para la respuesta'), { target: { files: [archivo] } });
  elegir();
  await screen.findByAltText('Vista previa de tu respuesta con foto');
  expect(envios).toHaveLength(0);
  expect(screen.queryByLabelText('Respuesta pública')).toBeNull();
  abrir('¿Qué talla?');
  expect(screen.queryByAltText('Vista previa de tu respuesta con foto')).toBeNull();
  abrir('¿De qué color?');
  fireEvent.click(screen.getByRole('button', { name: 'Quitar foto' }));
  expect((screen.getByLabelText('Respuesta pública') as HTMLTextAreaElement).value).toBe('Texto que quiero conservar');
  elegir();
  fireEvent.click(await screen.findByRole('button', { name: 'Publicar foto' }));
  await screen.findByRole('alert');
  expect(screen.getByAltText('Vista previa de tu respuesta con foto')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Publicar foto' }));
  await screen.findByText('Foto publicada.');
  expect(envios).toEqual(Array(2).fill({ comentario_id: 'uno', solicitud_id: imagen.solicitudId,
    imagen: { mime: imagen.mime, base64: imagen.base64 } }));
  abrir('¿De qué color?');
  expect((screen.getByLabelText('Respuesta pública') as HTMLTextAreaElement).value).toBe('Texto que quiero conservar');
  elegir();
  await screen.findByAltText('Vista previa de tu respuesta con foto');
  fireEvent(window, new Event('cutgc:comunidad-cuenta'));
  fireEvent.click(await screen.findByRole('button', { name: 'Video con prenda' }));
  await screen.findByText('¿De qué color?');
  abrir('¿De qué color?');
  expect(screen.queryByAltText('Vista previa de tu respuesta con foto')).toBeNull();
  expect((screen.getByLabelText('Respuesta pública') as HTMLTextAreaElement).value).toBe('');
});

it('ajusta fotos de cámara sin deformarlas y detecta entradas que TikTok rechaza', async () => {
  expect(fotos.dimensionesFoto(3000, 4000)).toEqual({ ancho: 1080, alto: 1440 });
  expect(fotos.dimensionesFoto(4000, 3000)).toEqual({ ancho: 1440, alto: 1080 });
  expect(fotos.dimensionesFoto(1920, 360)).toEqual({ ancho: 1920, alto: 360 });
  expect(() => fotos.dimensionesFoto(128, 720)).toThrow(/360/);
  expect(() => fotos.dimensionesFoto(4096, 360)).toThrow(/panorámica/);
  const preparar = (f: File) => fotos.prepararFoto(f, new AbortController().signal);
  await expect(preparar(new File(['a'], 'foto.svg', { type: 'image/svg+xml' }))).rejects.toThrow(/JPG/);
  await expect(preparar(new File([], 'foto.png', { type: 'image/png' }))).rejects.toThrow(/vacío/);
});
