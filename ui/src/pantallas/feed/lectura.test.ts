import { afterEach, expect, it, vi } from 'vitest';
import { cargarFeed, confirmarVideoEnLinea } from './cuenta';

const exito = { estado: 'ok', completa: true, at: 100 };
const permiso = { conectada: true, estado: 'conectada', scopes: ['video.list'], usuario: { username: 'cuenta' } };
const clip = { content_id: '7100000000000000001', descripcion: 'Vestido', publicacion: 'publico', origen: 'display', muestras_vinculadas: [] };
const leer = () => cargarFeed(new AbortController().signal);
function configurar(estado: object, display: object | null, items: object[] = []) {
  const fetch = vi.fn(async (ruta: string) => new Response(JSON.stringify(
    ruta.startsWith('/api/display/') ? { ...permiso, ...estado } : { items, display },
  )));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());

it('autoriza por ID sin descargar la colección, exige el mismo actor para ventas y descarta la copia', async () => {
  let username = 'otra', copia = false, origen = 'display_y_ventas';
  const fetch = vi.fn(async (ruta: string) => {
    const datos = ruta === '/api/session' ? { cuenta: { username } } : ruta === '/api/display/estado'
      ? permiso : { video: { ...clip, origen } };
    return new Response(JSON.stringify(datos), { headers: { 'X-CH-Fuente': copia ? 'copia' : 'hub' } });
  });
  vi.stubGlobal('fetch', fetch);
  const confirmar = () => confirmarVideoEnLinea(clip.content_id, new AbortController().signal);
  expect(await confirmar()).toBe(false);
  username = '@CUENTA';
  expect(await confirmar()).toBe(true);
  fetch.mockClear();
  origen = 'display';
  expect(await confirmar()).toBe(true);
  expect(fetch.mock.calls.map(([ruta]) => ruta)).toEqual(['/api/catalogo/videos/' + clip.content_id, '/api/display/estado']);
  copia = true;
  await expect(confirmar()).rejects.toThrow();
});

it('la primera sincronización pendiente se distingue de un listado completo vacío', async () => {
  configurar({ ultima_sync: null }, null);
  expect(await leer()).toEqual({ estado: 'sincronizar' });
  configurar({ ultima_sync: exito }, { misma_cuenta: true, ultima_sync_at: 100 });
  expect(await leer()).toMatchObject({ estado: 'listo', videos: [] });
});

it('si TikTok revocó video.list omite la lectura del catálogo guardado', async () => {
  const fetch = configurar({ ultima_sync: { at: 110, estado: 'error', error: { codigo: 'permiso_faltante' } }, conectada_at: 90 }, { misma_cuenta: true }, [clip]);
  expect(await leer()).toEqual({ estado: 'permiso' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('una sincronización parcial conserva los videos confirmados y distingue la ausencia de evidencia', async () => {
  const ultima_sync = { estado: 'parcial', completa: false, error: { codigo: 'limite' } };
  configurar({ ultima_sync }, { misma_cuenta: true }, [clip, { ...clip, content_id: '1234', publicacion: 'no_confirmado' }]);
  expect(await leer()).toMatchObject({ estado: 'listo', videos: [clip] });
  configurar({ ultima_sync }, { misma_cuenta: true });
  expect(await leer()).toEqual({ estado: 'sync_error' });
  configurar({ ultima_sync }, { misma_cuenta: false }, [clip]);
  expect(await leer()).toEqual({ estado: 'cuenta' });
});
