import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PlanVideoCambios } from '../../spec/contrato';
import { hoyLocal, sumarDias } from '../src/dominio';
import { fijarEspacioVerificado } from '../src/nube/entorno';
import { ActivarPlanVitrina } from '../src/pantallas/flujos/agenda/ActivarPlanVitrina';
import { TarjetaPlanProducto } from '../src/pantallas/flujos/agenda/TarjetaPlanProducto';
import { PantallaAgenda } from '../src/pantallas/flujos/agenda/PantallaAgenda';
import { grabacionesPendientes, type PlanProducto } from '../src/pantallas/flujos/agenda/grabaciones';
import { agruparPorDia, ocupacionDia } from '../src/pantallas/flujos/agenda/logica';

const dobles = vi.hoisted(() => ({ editar: vi.fn(), pedir: vi.fn(), trabajo: vi.fn() }));
vi.mock('../src/nube/servicio', () => ({ fetchCorte: dobles.pedir }));
vi.mock('../src/pantallas/flujos/datos', async importar => ({ ...await importar<typeof import('../src/pantallas/flujos/datos')>(), useDatosTrabajo: dobles.trabajo }));
vi.mock('../src/pantallas/muestras/CabeceraListado', () => ({ CabeceraListado: () => null }));
vi.mock('@/datos', async importar => ({ ...await importar<typeof import('../src/datos')>(), useAcciones: () => ({ editarPlan: dobles.editar }) }));

const hoy = hoyLocal();
function plan(i: number): PlanProducto {
  return { id: 'id-' + i, product_id: String(1000 + i), application_id: null, titulo: 'Prenda ' + i,
    fecha_plan: sumarDias(hoy, i), estado: 'planeada', rev: 1 } as PlanProducto;
}
const json = (data: object, status = 200) => new Response(JSON.stringify(data), { status });
afterEach(() => { cleanup(); vi.resetAllMocks(); fijarEspacioVerificado(); });

it('activa una cuenta una sola vez por pulsación y actualiza las consultas al terminar', async () => {
  const scope = 'a'.repeat(64), refrescar = vi.fn();
  fijarEspacioVerificado(scope);
  dobles.pedir.mockResolvedValueOnce(json({ activa: false })).mockResolvedValueOnce(json({ activa: true, total: 7, creados: 3, agendados: 1, conservados: 3 }));
  render(createElement(ActivarPlanVitrina, { alActualizar: refrescar }));
  fireEvent.click(screen.getByRole('button', { name: 'Programar videos de vitrina' }));
  await screen.findByRole('button', { name: 'Actualizar plan de vitrina' });
  expect(screen.getByRole('status').textContent).toContain('4 con nueva fecha');
  expect(dobles.pedir).toHaveBeenLastCalledWith('/api/plan/vitrina', expect.objectContaining({ method: 'POST',
    headers: expect.objectContaining({ 'X-Corte-Cache-Scope': scope }), body: '{}' }));
  expect(refrescar).toHaveBeenCalledOnce();
});

it('un fallo de actualización conserva la posibilidad de reintentar', async () => {
  const refrescar = vi.fn();
  dobles.pedir.mockResolvedValueOnce(json({activa: true})).mockResolvedValueOnce(json({ error: { mensaje: 'Vuelve a conectar TikTok Shop.' } }, 503));
  render(createElement(ActivarPlanVitrina, { alActualizar: refrescar }));
  fireEvent.click(await screen.findByRole('button', { name: 'Actualizar plan de vitrina' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Vuelve a conectar TikTok Shop.');
  expect(refrescar).not.toHaveBeenCalled();
});

it('ubica 2401 grabaciones en semanas y meses sin duplicar el plan con muestra', async () => {
  const planes = Array.from({ length: 2401 }, (_,i) => plan(i));
  const ultimo = planes.at(-1)!;
  const duplicado = { ...planes[0]!, application_id: 'muestra-1' };
  const todos = [...planes,duplicado];
  expect(grabacionesPendientes([], todos)).toHaveLength(2401);
  const porDia = agruparPorDia([], todos);
  expect(ocupacionDia(hoy,porDia.get(hoy),2,[0,1,2,3,4,5,6]).usados).toBe(1);
  dobles.trabajo.mockReturnValue({ items:[], pendientes:[], planes:todos, avisos:[], ritmo:{ capacidad:2,dias:[0,1,2,3,4,5,6] },
    listo:true, planesListos:true, error:null, errorPlanes:null, refrescar:vi.fn() });
  dobles.pedir.mockResolvedValue(json({activa:true}));
  render(createElement(PantallaAgenda));
  fireEvent.change(screen.getByLabelText('Ir a fecha'), { target:{ value:ultimo.fecha_plan } });
  expect((await screen.findByRole('link', { name: new RegExp(ultimo.titulo + '$') })).getAttribute('href')).toBe('#/productos/' + ultimo.product_id);
});

it('reprograma y registra el avance por ID y revisión y vuelve a abrir los datos guardados', async () => {
  let guardado = plan(1);
  dobles.editar.mockImplementation(async (id: string, cambios: PlanVideoCambios) => {
    expect(id).toBe(guardado.id);
    expect(cambios.rev).toBe(guardado.rev);
    guardado = { ...guardado, ...cambios, rev: guardado.rev + 1 } as PlanProducto;
    return { estado:'aplicada', deshacer:vi.fn() };
  });
  const pintar = () => render(createElement(TarjetaPlanProducto, { plan:guardado }));
  const primera = pintar();
  fireEvent.click(screen.getByRole('button',{name:'Cambiar fecha'}));
  const fecha = sumarDias(hoy, 5);
  fireEvent.change(screen.getByLabelText('Fecha de grabación'), {target:{value:fecha}});
  fireEvent.click(screen.getByRole('button',{name:'Guardar fecha'}));
  await waitFor(() => expect(guardado.fecha_plan).toBe(fecha));
  primera.unmount();
  const segunda = pintar();
  fireEvent.click(screen.getByRole('button',{name:'Marcar video listo'}));
  await waitFor(() => expect(guardado.estado).toBe('video_listo'));
  segunda.unmount();
  pintar();
  expect(screen.getByRole('button', {name:'Ya lo publiqué'})).toBeTruthy();
  expect(screen.getByRole('link', {name:new RegExp(guardado.titulo + '$')}).getAttribute('href')).toBe('#/productos/' + guardado.product_id);
});
