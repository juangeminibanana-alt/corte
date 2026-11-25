import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { within } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SesionNativa } from './clienteNativo';

const mocks = vi.hoisted(() => ({
  leerSesionNativa: vi.fn(), accionNativa: vi.fn(), pedir: vi.fn(), plataforma: vi.fn(),
  temaNativo: vi.fn(), interfazLista: vi.fn(),
}));
vi.mock('./clienteNativo', () => ({ leerSesionNativa: mocks.leerSesionNativa, accionNativa: mocks.accionNativa }));
vi.mock('@/plataforma', async () => ({
  ...(await vi.importActual<typeof import('@/plataforma')>('@/plataforma')),
  infoPlataforma: mocks.plataforma, avisarInterfazLista: mocks.interfazLista, avisarTemaNativo: mocks.temaNativo,
}));
vi.mock('../datos/transporte', () => ({ obtenerTransporte: async () => ({ pedir: mocks.pedir }) }));

import { AccesoClienteNativo } from './AccesoClienteNativo';
import { fetchCorte } from './servicio';
import { ErrorHub } from '../datos/errores';

const inicial: SesionNativa = {
  native_client: true, platform: 'android', authenticated: false,
  connected: false, offline: true, hay_copia: false,
};

describe('acceso nativo y transporte de Android', () => {
  let contenedor: HTMLDivElement;
  let raiz: Root;
  let sesion: SesionNativa;
  const montado = vi.fn();
  const desmontado = vi.fn();

  function DatosPrivados() {
    useEffect(() => { montado(); return () => { desmontado(); }; }, []);
    return <p>Resultados privados del creador</p>;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(async (ruta: string) => {
      if (ruta !== '/api/cloud/session') throw new Error('Ruta de prueba inesperada');
      return Response.json({ cloud: true, authenticated: sesion.authenticated, owner_scope: 'a'.repeat(64) });
    }));
    vi.clearAllMocks();
    sesion = { ...inicial };
    mocks.leerSesionNativa.mockImplementation(async () => ({ ...sesion }));
    mocks.plataforma.mockReturnValue({ plataforma: 'android' });
    contenedor = document.createElement('div');
    document.body.appendChild(contenedor);
    raiz = createRoot(contenedor);
  });

  afterEach(async () => {
    await act(async () => { raiz.unmount(); });
    contenedor.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function mostrar() {
    await act(async () => { raiz.render(<AccesoClienteNativo inicial={sesion}><DatosPrivados /></AccesoClienteNativo>); });
  }

  it('mantiene privado el estudio antes de elegir una cuenta', async () => {
    await mostrar();
    expect(contenedor.textContent).toContain('Tu estudio de creación');
    expect(contenedor.textContent).not.toContain('Resultados privados');
    expect(montado).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(7500); });
    expect(mocks.leerSesionNativa.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(montado).not.toHaveBeenCalled();
  });

  it.each(['android', 'windows'] as const)('comunica al shell de %s que la portada está lista', async plataforma => {
    sesion = { ...inicial, platform: plataforma };
    mocks.plataforma.mockReturnValue({ plataforma });
    await mostrar();
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });

    expect(mocks.interfazLista).toHaveBeenCalledTimes(1);
    if (plataforma === 'android') {
      expect(mocks.temaNativo).toHaveBeenCalledExactlyOnceWith('oscuro');
      expect(mocks.temaNativo).toHaveBeenCalledBefore(mocks.interfazLista);
    } else {
      expect(mocks.temaNativo).not.toHaveBeenCalled();
    }
  });

  it.each(['android','windows'] as const)('abre el selector en %s con un toque e ignora códigos antiguos', async plataforma => {
    mocks.plataforma.mockReturnValue({ plataforma });
    sesion = Object.assign({ ...inicial, platform: plataforma }, { pending: { user_code: 'WXYZ-9876' } });
    mocks.accionNativa.mockImplementationOnce(async () => { sesion = { ...sesion, connecting: true }; });
    await mostrar();
    await act(async () => { contenedor.querySelector('button')!.click(); });
    expect(mocks.accionNativa).toHaveBeenCalledExactlyOnceWith('connect', undefined);
    expect(contenedor.textContent).not.toMatch(/WXYZ|autoriza|código/i);
    expect(contenedor.querySelector('[role="status"]')?.textContent).toContain(plataforma === 'android' ? 'Android' : 'Edge');
    sesion = { ...sesion, connecting: false, authenticated: true, connected: true, offline: false };
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(contenedor.textContent).toContain('Resultados privados del creador');
  });

  it('inicia una sola solicitud aunque se pulse dos veces y recupera el código si no se abre el navegador', async () => {
    sesion = { ...inicial, browser_login: true };
    let resolver!: () => void;
    const continua = new Promise<void>(resuelve => { resolver = resuelve; });
    mocks.accionNativa.mockImplementationOnce(async () => {
      await continua;
      sesion = { ...sesion, browser_pending: true, connecting: true, user_code: 'ABCD-2345' };
      throw new Error('No se pudo abrir el navegador.');
    });
    await mostrar();
    const pantalla = within(contenedor);
    const boton = pantalla.getByRole('button', { name: 'Continuar con Google en el navegador' });
    await act(async () => { boton.click(); boton.click(); });
    expect(mocks.accionNativa).toHaveBeenCalledExactlyOnceWith('connect', undefined);
    expect((boton as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { resolver(); });
    expect(pantalla.getByRole('heading').textContent).toBe('Aprueba este dispositivo');
    expect(pantalla.getByRole('alert').textContent).toBe('No se pudo abrir el navegador.');
    expect(pantalla.getByText('ABCD-2345')).toBeTruthy();
    expect(pantalla.getByText(/con Atrás o desde tus aplicaciones recientes/)).toBeTruthy();
    expect(montado).not.toHaveBeenCalled();

    await act(async () => { pantalla.getByRole('button', { name: 'Volver a abrir el navegador' }).click(); });
    expect(mocks.accionNativa).toHaveBeenLastCalledWith('connect', { reabrir: true });
    expect(pantalla.getByText('ABCD-2345')).toBeTruthy();
    expect(pantalla.queryByRole('alert')).toBeNull();
  });

  it('cancela el intento pendiente, descarta una lectura antigua y permite empezar de nuevo', async () => {
    const pendiente = { ...inicial, browser_login: true, browser_pending: true, connecting: true, user_code: 'ABCD-2345' };
    sesion = pendiente;
    await mostrar();
    let devolverAntigua!: (s: SesionNativa) => void;
    mocks.leerSesionNativa.mockImplementationOnce(() => new Promise<SesionNativa>(r => { devolverAntigua = r; }));
    await act(async () => { window.dispatchEvent(new Event('creatorhub-reanudar')); });
    mocks.accionNativa.mockImplementationOnce(async () => { sesion = { ...inicial, browser_login: true }; });
    const pantalla = within(contenedor);
    await act(async () => { pantalla.getByRole('button', { name: 'Cancelar solicitud' }).click(); });
    expect(mocks.accionNativa).toHaveBeenCalledExactlyOnceWith('connect', { cancelar: true });
    await act(async () => { devolverAntigua(pendiente); });
    expect(pantalla.queryByText('ABCD-2345')).toBeNull();
    await act(async () => { pantalla.getByRole('button', { name: 'Continuar con Google en el navegador' }).click(); });
    expect(mocks.accionNativa).toHaveBeenLastCalledWith('connect', undefined);
    expect(montado).not.toHaveBeenCalled();
  });

  it('espera el acuse nativo al volver del navegador antes de montar los datos privados', async () => {
    sesion = { ...inicial, browser_login: true, browser_pending: true, connecting: true };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ cloud: true, authenticated: true, owner_scope: 'a'.repeat(64) })));
    await mostrar();
    await act(async () => { window.dispatchEvent(new Event('creatorhub-reanudar')); });
    expect(within(contenedor).getByRole('status').textContent).toContain('Esperando tu aprobación');
    expect(montado).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    sesion = { ...inicial, browser_login: true, authenticated: true, connected: true, offline: false };
    await act(async () => { window.dispatchEvent(new Event('creatorhub-reanudar')); });
    expect(contenedor.textContent).toContain('Resultados privados del creador');
    expect(montado).toHaveBeenCalledTimes(1);
  });

  it('permite cancelar mientras se prepara el navegador y lee su estado al volver a verse la portada', async () => {
    sesion = { ...inicial, browser_login: true, connecting: true };
    await mostrar();
    const pantalla = within(contenedor);
    expect((pantalla.getByRole('button', { name: 'Abriendo el navegador…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(pantalla.getByRole('status').textContent).toContain('Preparando la solicitud');
    expect(pantalla.getByRole('button', { name: 'Cancelar solicitud' })).toBeTruthy();
    sesion = { ...sesion, browser_pending: true, user_code: 'ABCD-2345' };
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(pantalla.getByText('ABCD-2345')).toBeTruthy();
    expect(pantalla.getByRole('button', { name: 'Volver a abrir el navegador' })).toBeTruthy();
    expect(montado).not.toHaveBeenCalled();
  });

  it('muestra el error del dispositivo al vencer la solicitud y ofrece un nuevo intento', async () => {
    sesion = { ...inicial, browser_login: true, browser_pending: true, user_code: 'ABCD-2345' };
    await mostrar();
    sesion = { ...inicial, browser_login: true, error: 'La solicitud venció. Vuelve a iniciar el acceso.' };
    await act(async () => { window.dispatchEvent(new Event('creatorhub-conexion')); });
    const pantalla = within(contenedor);
    expect(pantalla.getByRole('alert').textContent).toBe(sesion.error);
    expect(pantalla.queryByText('ABCD-2345')).toBeNull();
    expect(pantalla.getByRole('button', { name: 'Continuar con Google en el navegador' })).toBeTruthy();
  });

  it('descarta un código malformado mientras espera y mantiene Reabrir y Cancelar', async () => {
    sesion = { ...inicial, browser_login: true, browser_pending: true, user_code: 'identificador-interno-de-prueba' };
    await mostrar();
    const pantalla = within(contenedor);
    expect(contenedor.textContent).not.toContain(sesion.user_code);
    expect(pantalla.queryByText('Código de este dispositivo')).toBeNull();
    expect(pantalla.getByRole('button', { name: 'Volver a abrir el navegador' })).toBeTruthy();
    expect(pantalla.getByRole('button', { name: 'Cancelar solicitud' })).toBeTruthy();
  });

  it.each(['android', 'windows'] as const)('mantiene el acceso configurado de %s al recibir datos de una solicitud antigua', async plataforma => {
    sesion = { ...inicial, platform: plataforma, browser_login: plataforma === 'windows', browser_pending: true, user_code: 'ABCD-2345' };
    mocks.plataforma.mockReturnValue({ plataforma });
    await mostrar();
    expect(within(contenedor).getByRole('button', { name: /^Continuar con Google$/ })).toBeTruthy();
    expect(contenedor.textContent).not.toMatch(/navegador|ABCD-2345/i);
  });

  it('mantiene disponibles las dos decisiones de migración tras autenticar en modo navegador', async () => {
    sesion = { ...inicial, authenticated: true, connected: true, browser_login: true, migration_pending: true };
    await mostrar();
    const pantalla = within(contenedor);
    expect(pantalla.getByRole('button', { name: 'Recuperar organización anterior' })).toBeTruthy();
    expect(pantalla.getByRole('button', { name: 'Conservarla para después' })).toBeTruthy();
    expect(pantalla.queryByRole('button', { name: /Google/ })).toBeNull();
  });

  it('entra al elegir la cuenta y desmonta los datos privados cuando se revoca la sesión', async () => {
    await mostrar();
    sesion = { ...sesion, authenticated: true, connected: true, offline: false };
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(contenedor.textContent).toContain('Resultados privados del creador');
    expect(montado).toHaveBeenCalledTimes(1);
    sesion = { ...sesion, authenticated: false, connected: false, offline: true };
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(contenedor.textContent).toContain('Continuar con Google');
    expect(contenedor.textContent).not.toContain('Resultados privados');
    expect(desmontado).toHaveBeenCalledTimes(1);
  });

  it('conserva el montaje del propietario confirmado si falla la consulta nativa al recuperar el foco', async () => {
    sesion = { ...inicial, authenticated: true, connected: true, offline: false, browser_login: true };
    await mostrar();
    expect(montado).toHaveBeenCalledTimes(1);
    mocks.leerSesionNativa.mockRejectedValueOnce(new Error('corte temporal'));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(desmontado).not.toHaveBeenCalled();
    expect(within(contenedor).getByText('Resultados privados del creador')).toBeTruthy();
  });

  it('revalida al recibir el evento nativo y conserva el estado ante un fallo temporal', async () => {
    sesion = { ...sesion, authenticated: true, connected: false, hay_copia: true };
    await mostrar();
    mocks.leerSesionNativa.mockRejectedValueOnce(new Error('fallo temporal sintético'));
    await act(async () => { window.dispatchEvent(new Event('creatorhub-conexion')); });
    expect(contenedor.textContent).toContain('Resultados privados del creador');
    sesion = { ...sesion, authenticated: false };
    await act(async () => { window.dispatchEvent(new Event('creatorhub-conexion')); });
    expect(contenedor.textContent).toContain('Continuar con Google');
    expect(contenedor.textContent).not.toContain('Resultados privados');
  });

  it('envía el cuerpo JSON de la mutación Android por el puente sin hacer fetch POST', async () => {
    const cuerpo = { ops: [{ op_id: 'synthetic-op-1', tipo: 'nota.crear', datos: { texto: 'Café ☕', fijada: false } }] };
    mocks.pedir.mockResolvedValueOnce({ resultados: [{ op_id: 'synthetic-op-1', estado: 'aplicada' }] });
    const r = await fetchCorte('/api/local/ops', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    expect(mocks.pedir).toHaveBeenCalledExactlyOnceWith('POST', '/api/local/ops', cuerpo);
    expect(fetch).not.toHaveBeenCalled();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ resultados: [{ op_id: 'synthetic-op-1', estado: 'aplicada' }] });
  });

  it('conserva el estado HTTP de errores del puente para no simular una mutación exitosa', async () => {
    mocks.pedir.mockRejectedValueOnce(new ErrorHub('red', 'Fallo temporal sintético', 503));
    const r = await fetchCorte('/api/sync', { method: 'POST', body: '{}' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: { codigo: 'red', mensaje: 'Fallo temporal sintético' } });
    expect(fetch).not.toHaveBeenCalled();
  });
});
