import { act, createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ListaNotas } from '../src/bloques/catalogo/ListaNotas';
import { fijarClienteNativo, fijarEspacioVerificado } from '../src/nube/entorno';

const api = vi.hoisted(() => ({ consulta: vi.fn(), crearNota: vi.fn(), editarNota: vi.fn() }));
vi.mock('@/datos', async (original) => ({
  ...await original<typeof import('../src/datos')>(), useConsulta: api.consulta, useAcciones: () => api,
}));
const muestra = (id: string) => createElement(ListaNotas, { entidad: 'muestra', entidadId: id });
const base = { id: 'n1', entidad: 'muestra', entidad_id: 'A', texto: 'Algodón', rev: 3, fijada: false, actualizado_at: 100 };
const editar = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Acciones de la nota' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Editar' }));
};
const escribir = (etiqueta: string, texto: string) =>
  fireEvent.change(screen.getByRole('textbox', { name: etiqueta }), { target: { value: texto } });
const valor = (etiqueta: string) => (screen.getByRole('textbox', { name: etiqueta }) as HTMLTextAreaElement).value;
function esperarRespuesta() {
  let resolver!: (dato: object) => void;
  const respuesta = new Promise<object>(res => { resolver = res; });
  return { respuesta, resolver };
}
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.resetAllMocks(); fijarEspacioVerificado(); fijarClienteNativo(false);
});

it('conserva una edición al volver antes del autosave y no duplica el guardado ya iniciado', async () => {
  vi.useFakeTimers();
  fijarClienteNativo(true); fijarEspacioVerificado('a'.repeat(64));
  api.consulta.mockReturnValue({ datos: { items: [base] } });
  const envio = esperarRespuesta();
  api.editarNota.mockReturnValue(envio.respuesta);
  const pagina = render(muestra('A'));
  editar(); escribir('Editar', 'Algodón peinado');
  pagina.rerender(muestra('B'));
  await act(() => vi.advanceTimersByTimeAsync(900));
  expect(api.editarNota).not.toHaveBeenCalled();
  pagina.rerender(muestra('A'));
  expect(valor('Editar')).toBe('Algodón peinado');
  await act(() => vi.advanceTimersByTimeAsync(710));
  expect(api.editarNota).toHaveBeenCalledExactlyOnceWith('n1', { texto: 'Algodón peinado', rev: 3 });
  pagina.rerender(muestra('B')); pagina.rerender(muestra('A'));
  await act(() => vi.advanceTimersByTimeAsync(1200));
  expect(api.editarNota).toHaveBeenCalledTimes(1);
  await act(async () => envio.resolver({ estado: 'aplicada', objeto: { ...base, texto: 'Algodón peinado', rev: 4 } }));
  expect(valor('Editar')).toBe('Algodón peinado');
  fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
  expect(screen.queryByRole('textbox', { name: 'Editar' })).toBeNull();
});

it('la respuesta tardía de un alta no vacía el mismo texto en otra muestra o en otra cuenta', async () => {
  fijarClienteNativo(true); fijarEspacioVerificado('b'.repeat(64));
  api.consulta.mockReturnValue({ datos: { items: [] } });
  const envio = esperarRespuesta();
  api.crearNota.mockReturnValue(envio.respuesta);
  const pagina = render(muestra('A'));
  escribir('Nueva nota', 'Medir la manga');
  fireEvent.click(screen.getByRole('button', { name: 'Agregar nota' }));
  pagina.rerender(muestra('B'));
  expect(valor('Nueva nota')).toBe('');
  escribir('Nueva nota', 'Medir la manga');
  pagina.rerender(muestra('A'));
  fireEvent.click(screen.getByRole('button', { name: 'Agregar nota' }));
  expect(api.crearNota).toHaveBeenCalledTimes(1);
  pagina.rerender(muestra('B'));
  await act(async () => envio.resolver({ estado: 'aplicada' }));
  expect(valor('Nueva nota')).toBe('Medir la manga');
  fijarEspacioVerificado('c'.repeat(64)); pagina.rerender(muestra('B'));
  expect(valor('Nueva nota')).toBe('');
  fijarEspacioVerificado('b'.repeat(64)); pagina.rerender(muestra('A'));
  expect(valor('Nueva nota')).toBe('');
  pagina.rerender(muestra('B'));
  expect(valor('Nueva nota')).toBe('Medir la manga');
});
