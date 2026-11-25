import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccesoGoogleWindows, leerIntentoWindows, retornoWindows } from './AccesoGoogleWindows';

const sdk = vi.hoisted(() => ({
  setPersistence: vi.fn(), signInWithRedirect: vi.fn(), getRedirectResult: vi.fn(), signInWithPopup: vi.fn(),
  signOut: vi.fn(), browserSessionPersistence: {}, GoogleAuthProvider: class { setCustomParameters = vi.fn(); },
}));
vi.mock('./firebase', () => ({ clienteFirebase: async () => ({ auth: {}, sdk }), errorGoogle: () => ({ mensaje: 'Google canceló el acceso' }) }));
const origen = '/acceso-windows';
const estado = 'A'.repeat(43), challenge = 'B'.repeat(42) + 'A', codigo = 'C'.repeat(42) + 'A';
const hash = '#port=54321&state=' + estado + '&challenge=' + challenge;

describe('regreso a CUTGC tras elegir cuenta Google en Windows', () => {
  let nodo: HTMLDivElement, raiz: Root;
  const red = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear(); history.replaceState(null, '', origen);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', red);
    red.mockImplementation(async (ruta: string) => Response.json(ruta === '/api/cloud/config'
      ? { auth_provider: 'firebase', firebase: { apiKey: 'config-publica' } } : { code: codigo }));
    sdk.signOut.mockResolvedValue(undefined);
    nodo = document.createElement('div'); document.body.append(nodo); raiz = createRoot(nodo);
  });
  afterEach(async () => { await act(async () => raiz.unmount()); nodo.remove(); vi.unstubAllGlobals(); });
  async function mostrar() { await act(async () => raiz.render(<AccesoGoogleWindows />)); }
  it('selecciona Google directamente con un intento local nuevo', async () => {
    history.replaceState(null, '', origen + hash);
    await mostrar();
    expect(sdk.signInWithRedirect).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('');
    expect(nodo.querySelector('button')).toBeNull();
  });
  it('sin un intento local válido no abre Google ni llama a la nube', async () => {
    history.replaceState(null, '', origen + hash.replace('54321', '443'));
    await mostrar();
    expect(sdk.signInWithRedirect).not.toHaveBeenCalled();
    expect(red).not.toHaveBeenCalled();
  });
  it('tras una selección completa sólo canjea la identidad en CUTGC', async () => {
    history.replaceState(null, '', origen + hash);
    const inicio = leerIntentoWindows()!;
    sdk.getRedirectResult.mockResolvedValueOnce({ providerId: 'google.com', user: { getIdToken: async () => 'identidad-de-prueba' } });
    await mostrar();
    const intercambio = red.mock.calls.filter(([ruta]) => ruta === '/api/native/auth/windows/code');
    expect(intercambio).toHaveLength(1);
    expect(JSON.parse(intercambio[0]![1].body)).toEqual({ state: estado, code_challenge: challenge, id_token: 'identidad-de-prueba' });
    expect(retornoWindows(inicio.intento, codigo)).toBe('http://127.0.0.1:54321/cutgc/google/retorno?state=' + estado + '&code=' + codigo);
    expect(sdk.signInWithRedirect).not.toHaveBeenCalled();
    expect(sdk.signOut).toHaveBeenCalledTimes(1);
    expect(sessionStorage.length).toBe(0);
  });
  it('ofrece recuperar la selección cuando el navegador aisló la sesión', async () => {
    history.replaceState(null, '', origen + hash); leerIntentoWindows();
    sdk.getRedirectResult.mockResolvedValueOnce(null);
    await mostrar();
    expect(nodo.querySelector('button')?.textContent).toBe('Elegir cuenta de Google');
    expect(sdk.signInWithRedirect).not.toHaveBeenCalled();
  });
});
