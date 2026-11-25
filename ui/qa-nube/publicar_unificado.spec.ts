import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolverRuta } from '../src/app/tablaRutas';
import { BASE, PARTE, pedir, subirArchivo, validarArchivo } from '../src/pantallas/videos/publicar/servicio';
import { identificadorArchivo } from '../src/plataforma/archivoVideo';

const cuenta = 'a'.repeat(64);
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } });
const video = (nombre: string, size = 16) => new File([new Uint8Array(size)], nombre, { type: 'video/mp4' });
afterEach(() => { vi.unstubAllGlobals(); delete (window as Window & {CreatorHubAndroid?: unknown}).CreatorHubAndroid; });

describe('Publicaciones en la interfaz compartida', () => {
  it('resuelve publicar como formulario y conserva las fichas de videos existentes', () => {
    expect(resolverRuta('#/videos/publicar?producto=123').def?.exporta).toBe('PantallaPublicar');
    expect(resolverRuta('#/videos/123').def?.exporta).toBe('PantallaVideo');
  });
  it('sube el archivo pequeño a la cuenta prevista sin publicar', async () => {
    const fetch = vi.fn(async (_ruta: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('X-Corte-Cache-Scope')).toBe(cuenta);
      expect(init.method).toBe('POST');
      expect((init.body as FormData).get('archivo')).toBeTruthy();
      return json({ file_id: 'archivo-demo' });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(subirArchivo(video('privado.mp4'), null, cuenta, vi.fn())).resolves.toBe('archivo-demo');
    expect(fetch.mock.calls.map(args => args[0])).toEqual([BASE + '/archivo']);
  });
  it('valida los acuses y manda el video grande por partes', async () => {
    const size = PARTE + 1;
    const fetch = vi.fn(async (ruta: string, init: RequestInit) => {
      if (ruta.endsWith('/iniciar')) return json({ partes: 2, carga_id: 'b'.repeat(40) });
      expect(init.method).toBe('PUT');
      const primera = ruta.endsWith('/1');
      expect((init.body as Blob).size).toBe(primera ? Math.floor(size / 2) : Math.ceil(size / 2));
      return json(primera ? { recibida: 1 } : { file_id: 'por-partes' });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(subirArchivo(video('muestra.webm', size), null, cuenta, vi.fn())).resolves.toBe('por-partes');
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('interrumpe la subida si cambia la respuesta del servidor', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ partes: 2, carga_id: 'c'.repeat(40) })).mockResolvedValueOnce(json({ recibida: 2 }));
    vi.stubGlobal('fetch', fetch);
    await expect(subirArchivo(video('video.mp4', PARTE + 1), null, cuenta, vi.fn())).rejects.toThrow(/no confirmó/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('asocia los bytes de Android al archivo elegido sin leerlo en JavaScript', async () => {
    const file = video('mi video.mp4');
    const subirParteVideo = vi.fn((_metodo: string, _ruta: string, _i: number, _f: number, _nombre: string, id: string) => {
      window.dispatchEvent(new CustomEvent('creatorhub-respuesta', { detail: { id, status: 200, cuerpo: JSON.stringify({ file_id: 'android' }) } }));
    });
    Object.assign(window, { CreatorHubAndroid: { identificarVideo: () => 'seleccion-1', subirParteVideo } });
    const seleccion = identificadorArchivo(file);
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await expect(subirArchivo(file, seleccion, cuenta, vi.fn())).resolves.toBe('android');
    expect(subirParteVideo).toHaveBeenCalledWith('POST', BASE + '/archivo', 0, file.size, file.name, expect.any(String), 'seleccion-1', cuenta);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rechaza tipos incompatibles y archivos vacíos antes de la subida', () => {
    expect(validarArchivo(video('documento.pdf'))).not.toBeNull();
    expect(validarArchivo(video('vacio.mp4', 0))).not.toBeNull();
    expect(validarArchivo(video('valido.MP4'))).toBeNull();
  });
});

it('detiene las partes pendientes cuando se cancela la primera y no efectúa una publicación', async () => {
  const cancelar = new AbortController();
  const fetch = vi.fn(async (ruta: string) => {
    if (ruta.endsWith('/iniciar')) return json({ partes: 2, carga_id: 'c'.repeat(40) });
    return json({ recibida: 1 });
  });
  vi.stubGlobal('fetch', fetch);
  await expect(subirArchivo(video('prueba.mp4', PARTE + 1), null, cuenta, () => cancelar.abort(), cancelar.signal)).rejects.toThrow('Se canceló la carga');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.map(([ruta]) => ruta)).toEqual([BASE + '/archivo/iniciar', BASE + '/archivo/' + 'c'.repeat(40) + '/partes/1']);
});

it('una carga de Windows sin respuesta expira sin reemitirse', async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn((_ruta: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('Abortado')), {once: true});
    }));
    vi.stubGlobal('fetch', fetch);
    const resultado = expect(subirArchivo(video('prueba.mp4'), null, cuenta, vi.fn())).rejects.toThrow(/tardó demasiado/);
    await vi.advanceTimersByTimeAsync(300000);
    await resultado;
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('solo reconoce como rechazo editable la validación estructurada de CUTGC', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({error: {codigo: 'parametros_invalidos', mensaje: 'Revisa la etiqueta.'}}), {status: 422}))
    .mockResolvedValueOnce(new Response('<html>Respuesta intermedia</html>', {status: 422}));
  vi.stubGlobal('fetch', fetch);
  await expect(pedir(BASE + '/agenda', cuenta, {})).rejects.toMatchObject({codigo: 'parametros_invalidos', http: 422});
  await expect(pedir(BASE + '/agenda', cuenta, {})).rejects.not.toHaveProperty('codigo');
});
