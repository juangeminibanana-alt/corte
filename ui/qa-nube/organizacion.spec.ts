import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { resolverRuta } from '../src/app/tablaRutas';
import { PantallaNotas, PantallaRecordatorios } from '../src/pantallas/organizacion';

const api = vi.hoisted(() => ({
  consulta: vi.fn(), crearRecordatorio: vi.fn(), editarRecordatorio: vi.fn(), borrarRecordatorio: vi.fn(),
}));
vi.mock('@/datos', async (original) => ({
  ...await original<typeof import('../src/datos')>(),
  useConsulta: api.consulta, useAcciones: () => api,
}));

const activo = {
  id: 'r-1', titulo: 'Grabar camisa azul', vence_at: 1800000000, repetir: 'semanal',
  entidad: 'producto', entidad_id: 'p-12', estado: 'activo', rev: 8,
};
const hecho = { ...activo, id: 'r-2', titulo: 'Editar toma', estado: 'hecho' };
function lista(items: unknown[]) {
  api.consulta.mockReturnValue({ datos: { items }, cargando: false, error: null, refrescar: vi.fn() });
}
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('la ruta global conserva las notas de productos y sus enlaces junto a las notas generales', () => {
  expect(resolverRuta('/notas').def?.exporta).toBe('PantallaNotas');
  const comun = { fijada: false, actualizado_at: 1800000000, rev: 1 };
  lista([
    { ...comun, id: 'n-1', texto: 'Medir la manga', entidad: 'producto', entidad_id: 'p-12' },
    { ...comun, id: 'n-2', texto: 'Preparar luces', entidad: 'general', entidad_id: null },
  ]);
  render(createElement(PantallaNotas));
  expect(screen.getByRole('link', { name: 'Actividad' }).getAttribute('href')).toBe('#/bandeja');
  expect(api.consulta).toHaveBeenCalledWith('notas', {});
  expect(screen.getByText('Medir la manga')).toBeTruthy();
  expect(screen.getByText('Preparar luces')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Ver producto' }).getAttribute('href')).toBe('#/productos/p-12');
});

it('filtra los recordatorios existentes y usa su revisión al marcarlos hechos', async () => {
  expect(resolverRuta('/recordatorios').def?.exporta).toBe('PantallaRecordatorios');
  lista([activo, hecho]);
  api.editarRecordatorio.mockResolvedValue({ estado: 'aplicada' });
  render(createElement(PantallaRecordatorios));
  expect(screen.getByRole('link', { name: 'Actividad' }).getAttribute('href')).toBe('#/bandeja');
  expect(screen.queryByText(hecho.titulo)).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Hechos' }));
  expect(screen.getByText(hecho.titulo)).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Activos' }));
  fireEvent.click(screen.getByRole('button', { name: 'Marcar hecho' }));
  await waitFor(() => expect(api.editarRecordatorio).toHaveBeenCalledExactlyOnceWith('r-1', { estado: 'hecho', rev: 8 }));
});

it('editar conserva la fecha, repetición y entidad del recordatorio; cancelar el borrado conserva el registro', async () => {
  lista([activo]);
  api.editarRecordatorio.mockResolvedValue({ estado: 'aplicada' });
  render(createElement(PantallaRecordatorios));
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
  const borrar = await screen.findByRole('dialog', { name: '¿Eliminar este recordatorio?' });
  fireEvent.click(within(borrar).getByRole('button', { name: 'Cancelar' }));
  expect(api.borrarRecordatorio).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  const editor = await screen.findByRole('dialog', { name: 'Editar recordatorio' });
  fireEvent.change(within(editor).getByRole('textbox', { name: 'Título' }), { target: { value: 'Ensayar la toma' } });
  fireEvent.click(within(editor).getByRole('button', { name: 'Guardar recordatorio' }));
  await waitFor(() => expect(api.editarRecordatorio).toHaveBeenCalledExactlyOnceWith('r-1', {
    titulo: 'Ensayar la toma', vence_at: activo.vence_at, repetir: 'semanal', rev: 8,
  }));
});
