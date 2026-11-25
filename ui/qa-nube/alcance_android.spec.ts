import { afterEach, expect, it, vi } from 'vitest';
import { crearTransporteAndroid } from '../src/datos/transporte_android';
import { fijarModoNube } from '../src/nube/entorno';

const solicitar = vi.hoisted(() => vi.fn());
vi.mock('../src/plataforma/archivoVideo', () => ({ peticionConAlcanceAndroid: solicitar }));
afterEach(() => { fijarModoNube(false); vi.resetAllMocks(); });

it('transmite el alcance original al puente y conserva un rechazo del servidor al cambiar de cuenta', async () => {
  fijarModoNube(true);
  const transporte = crearTransporteAndroid();
  const alcance = 'c'.repeat(64);
  const ruta = '/api/display/autorizar-gestion';
  const cuerpo = { confirmar: true };
  solicitar.mockResolvedValueOnce(Response.json({ url: 'https://www.tiktok.com/v2/auth/authorize/' }))
    .mockResolvedValueOnce(Response.json({ error: { codigo: 'conflicto', mensaje: 'La cuenta cambió' } }, { status: 409 }));
  expect(await transporte.pedir('POST', ruta, cuerpo, alcance)).toHaveProperty('url');
  expect(solicitar).toHaveBeenCalledExactlyOnceWith('POST', ruta, JSON.stringify(cuerpo), alcance);
  await expect(transporte.pedir('POST', ruta, cuerpo, alcance)).rejects.toHaveProperty('http', 409);
  await expect(transporte.pedir('POST', ruta, cuerpo, 'invalido')).rejects.toHaveProperty('http', 409);
  expect(solicitar).toHaveBeenCalledTimes(2);
});
