import { afterEach, expect, it, vi } from 'vitest';
import { fetchCorte } from '../src/nube/servicio';

const ruta = '/api/comunidad/directos/hilos';
const headers = { 'X-Corte-Cache-Scope': 'a'.repeat(64) };

function emitir(id: string, status: number, cuerpo: string, datos: Record<string, unknown> = {}) {
  window.dispatchEvent(new CustomEvent('creatorhub-respuesta', { detail: { id, status, cuerpo, ...datos } }));
}

function instalar() {
  const puente = { peticion: vi.fn(), peticionConAlcance: vi.fn() };
  Object.defineProperty(window, 'CreatorHubAndroid', { configurable: true, value: puente });
  return puente;
}

afterEach(() => {
  Reflect.deleteProperty(window, 'CreatorHubAndroid');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('mantiene el estado HTTP al sincronizar y el plazo que indicó el proveedor', async () => {
  const puente = instalar();
  puente.peticion.mockImplementation((_m, _r, _c, id: string) => emitir(id, 202, '{"sync_id":7}'));
  const sync = await fetchCorte('/api/sync', { method: 'POST', body: '{"tipo":"incremental"}' });
  expect(sync.status).toBe(202);
  expect(await sync.json()).toEqual({ sync_id: 7 });
  puente.peticionConAlcance.mockImplementation((_m, _r, _c, id: string) =>
    emitir(id, 429, '{"error":{"codigo":"limite"}}', { tipo: 'application/json; charset=utf-8', retryAfter: '42', Authorization: 'ignorado' }));
  const limitada = await fetchCorte(ruta, { headers });
  expect(limitada.status).toBe(429);
  expect(limitada.headers.get('Retry-After')).toBe('42');
  expect(limitada.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
  expect(limitada.headers.has('Authorization')).toBe(false);
  expect((await limitada.json()).error.codigo).toBe('limite');
});

it('conserva los éxitos sin contenido y permite detectar JSON inválido', async () => {
  const puente = instalar();
  puente.peticion.mockImplementationOnce((_m, _r, _c, id: string) => emitir(id, 204, ''))
    .mockImplementationOnce((_m, _r, _c, id: string) => emitir(id, 200, 'incompleta'));
  const vacia = await fetchCorte('/api/sync/cancelar', { method: 'POST' });
  expect(vacia.status).toBe(204);
  expect(await vacia.text()).toBe('');
  await expect((await fetchCorte('/api/sync', { method: 'POST' })).json()).rejects.toThrow();
});

it('una señal abortada antes del envío evita iniciar la operación', async () => {
  const puente = instalar();
  const control = new AbortController();
  control.abort();
  await expect(fetchCorte(ruta, { method: 'POST', headers, signal: control.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(puente.peticionConAlcance).not.toHaveBeenCalled();
});

it('retira la espera al cancelar después del envío y descarta la respuesta tardía', async () => {
  const puente = instalar();
  const control = new AbortController();
  const quitar = vi.spyOn(window, 'removeEventListener');
  const envio = fetchCorte(ruta, { method: 'POST', headers, signal: control.signal });
  const id = puente.peticionConAlcance.mock.calls[0]![3] as string;
  control.abort();
  await expect(envio).rejects.toMatchObject({ name: 'AbortError' });
  expect(quitar).toHaveBeenCalledWith('creatorhub-respuesta', expect.any(Function));
  emitir(id, 200, '{"ok":true}');
  expect(puente.peticionConAlcance).toHaveBeenCalledTimes(1);
});

it('agota el plazo de una respuesta perdida y sólo reenvía con otra petición explícita', async () => {
  vi.useFakeTimers();
  const puente = instalar();
  const primero = fetchCorte('/api/sync', { method: 'POST' });
  const observado = expect(primero).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(30_000);
  await observado;
  expect(puente.peticion).toHaveBeenCalledTimes(1);
  puente.peticion.mockImplementation((_m, _r, _c, id: string) => emitir(id, 202, '{"ya_en_curso":true}'));
  expect((await (await fetchCorte('/api/sync', { method: 'POST' })).json()).ya_en_curso).toBe(true);
  expect(puente.peticion).toHaveBeenCalledTimes(2);
});
