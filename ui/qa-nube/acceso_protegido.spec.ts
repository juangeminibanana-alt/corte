import { createElement, useEffect, useState } from 'react';
import { cleanup, render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccesoNube } from '../src/nube/AccesoNube';
import { cerrarSesionNube } from '../src/nube/entorno';

const entorno = vi.hoisted(() => ({ plataforma: 'android' }));
vi.mock('@/plataforma', async (original) => ({
  ...(await original<typeof import('../src/plataforma')>()),
  infoPlataforma: () => ({ plataforma: entorno.plataforma }),
}));
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const respuesta = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const estado = (authenticated = true) => ({ native_client: true, platform: entorno.plataforma, authenticated, connected: true, offline: false, hay_copia: true });
function Contenido() {
  useEffect(() => { void fetch('/api/privada'); }, []);
  return createElement('h2', null, 'Contenido de la cuenta');
}
const abrir = () => render(createElement(AccesoNube, { children: createElement(Contenido) }));
let nativa: () => Promise<Response>;
let remota: () => Promise<Response>;
let peticiones: string[];
let salir: () => Promise<Response>;
beforeEach(() => {
  entorno.plataforma = 'android';
  localStorage.clear(); sessionStorage.clear();
  window.location.hash = '#/videos/v/12345';
  nativa = () => respuesta(estado());
  remota = () => respuesta({ cloud: true, authenticated: true, owner_scope: A, cache_scope: A });
  salir = () => respuesta({});
  peticiones = [];
  vi.stubGlobal('fetch', vi.fn(async (ruta: string) => {
    peticiones.push(ruta);
    if (ruta === '/api/native/session') return nativa();
    if (ruta === '/api/cloud/session') return remota();
    if (ruta === '/api/privada') return respuesta({});
    if (ruta === '/api/native/logout') return salir();
    throw new Error('Ruta inesperada');
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe.each(['android', 'windows'])('Entrada protegida en %s', plataforma => {
  beforeEach(() => { entorno.plataforma = plataforma; });
  it('instalación limpia con enlace privado y una copia antigua', async () => {
    nativa = () => respuesta(estado(false));
    abrir();
    expect(await screen.findByRole('button', { name: 'Continuar con Google' })).toBeTruthy();
    expect(peticiones.every(r => r === '/api/native/session')).toBe(true);
  });
  it('un fallo del puente jamás habilita datos locales', async () => {
    nativa = () => respuesta({}, 404);
    abrir();
    expect(await screen.findByRole('button', { name: 'Volver a intentar' })).toBeTruthy();
    expect(peticiones).not.toContain('/api/privada');
  });
  it('la credencial guardada espera al servidor incluso con copia disponible', async () => {
    let confirmar: (r: Response) => void = () => {};
    remota = () => new Promise(resolve => { confirmar = resolve; });
    abrir();
    await waitFor(() => expect(peticiones).toContain('/api/cloud/session'));
    expect(peticiones).not.toContain('/api/privada');
    await act(async () => confirmar(await respuesta({ cloud: true, authenticated: true, owner_scope: A })));
    expect(await screen.findByText('Contenido de la cuenta')).toBeTruthy();
    expect(peticiones).toContain('/api/privada');
  });
  it.each([401, 503, 200])('mantiene cerrado con sesión caducada, sin red o sin identidad (%s)', async status => {
    remota = () => respuesta({ cloud: true, authenticated: true }, status);
    abrir();
    await waitFor(() => expect(peticiones).toContain('/api/cloud/session'));
    if (status !== 401) expect(await screen.findByText('Comprueba tu conexión')).toBeTruthy();
    expect(peticiones).not.toContain('/api/privada');
  });
  it('oculta al perder red y descarta el contenido anterior al cambiar de cuenta', async () => {
    abrir();
    await screen.findByText('Contenido de la cuenta');
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.queryByText('Contenido de la cuenta')).toBeNull();
    remota = () => respuesta({ cloud: true, authenticated: true, owner_scope: B });
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(localStorage.getItem('cutgc.espacio-verificado')).toBe(B + ':'));
    expect(screen.queryByText('Contenido de la cuenta')).toBeNull();
  });
});
it('cierra inmediatamente el contenido mientras el dispositivo espera respuesta del cierre', async () => {
  entorno.plataforma = 'windows';
  let terminar: (r: Response) => void = () => {};
  salir = () => new Promise(resolve => { terminar = resolve; });
  abrir();
  await screen.findByText('Contenido de la cuenta');
  let fin: Promise<void>;
  act(() => { fin = cerrarSesionNube(); });
  expect(screen.queryByText('Contenido de la cuenta')).toBeNull();
  expect(screen.getByText('Cerrando sesión')).toBeTruthy();
  await act(async () => { terminar(await respuesta({})); await fin; });
  expect(localStorage.getItem('cutgc.cierre-pendiente')).toBeNull();
});

it('conserva el mismo lugar al volver de una ficha y lo revela después de reconfirmar la misma cuenta', async () => {
  function Carrusel() {
    const [prenda, setPrenda] = useState('Prenda 1');
    return createElement('button', { onClick: () => setPrenda('Prenda 2') }, prenda);
  }
  render(createElement(AccesoNube, { children: createElement(Carrusel) }));
  const primero = await screen.findByRole('button', { name: 'Prenda 1' });
  act(() => primero.click());
  let confirmar: (r: Response) => void = () => {};
  remota = () => new Promise(resolve => { confirmar = resolve; });
  act(() => window.dispatchEvent(new Event('creatorhub-reanudar')));
  expect(screen.queryByRole('button', { name: 'Prenda 2' })).toBeNull();
  await act(async () => confirmar(await respuesta({ cloud: true, authenticated: true, owner_scope: A, cache_scope: A })));
  expect(await screen.findByRole('button', { name: 'Prenda 2' })).toBeTruthy();
});
