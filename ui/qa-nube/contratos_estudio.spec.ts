import { afterEach, expect, it, vi } from 'vitest';
import { abrirChat, listarChats } from '../src/pantallas/chat/servicio';
import { leerRutina, listarPlanes, resultadosPlan } from '../src/pantallas/ia/servicio';

const scope = 'a'.repeat(64);
const hilo = 'c0cc1703-cbfc-4e01-916d-ede8217a7bdd';
const resumen = { id: hilo, titulo: 'Rodaje', revision: 1, creado_at: 100, actualizado_at: 200 };

function responde(datos: unknown) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(datos)));
}
afterEach(() => vi.unstubAllGlobals());

it('rechaza planes sin guiones completos, rutinas truncadas y estados de atribución desconocidos', async () => {
  responde({ planes: [{ ...resumen, propuestas: [null] }], siguiente: null });
  await expect(listarPlanes(scope)).rejects.toMatchObject({ estado: 502 });
  responde({ activa: true });
  await expect(leerRutina(scope)).rejects.toMatchObject({ estado: 502 });
  responde({ items: [{ producto_id: '120', estado: 'sin_contrato' }] });
  await expect(resultadosPlan(scope, hilo, 7)).rejects.toMatchObject({ estado: 502 });
});

it('rechaza fechas fuera del calendario, un hilo ajeno al enlace y mensajes incompletos', async () => {
  responde({ conversaciones: [{ ...resumen, actualizado_at: 9e12 }], siguiente: null });
  await expect(listarChats(scope)).rejects.toMatchObject({ status: 502, codigo: 'respuesta_invalida' });
  responde({ ...resumen, id: 'otro', mensajes: [], pendiente: null });
  await expect(abrirChat(scope, hilo)).rejects.toMatchObject({ status: 502 });
  responde({ ...resumen, mensajes: [{ rol: 'asistente', creado_at: 200 }], pendiente: null });
  await expect(abrirChat(scope, hilo)).rejects.toMatchObject({ status: 502 });
  responde({ ...resumen, mensajes: [], pendiente: null });
  await expect(abrirChat(scope, hilo)).resolves.toMatchObject({ id: hilo, revision: 1 });
});

it('explica un timeout del transporte y efectúa un único intento', async () => {
  const fetch = vi.fn().mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
  vi.stubGlobal('fetch', fetch);
  await expect(abrirChat(scope, hilo)).rejects.toMatchObject({ status: 504, codigo: 'tiempo_agotado' });
  expect(fetch).toHaveBeenCalledTimes(1);
});
