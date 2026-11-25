import { Activity, createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PantallaIA } from '../src/pantallas/ia';
import { ErrorEstudio, type PlanIA, type PrendaIA } from '../src/pantallas/ia/servicio';

const api = vi.hoisted(() => ({
  cuentaIA: vi.fn(), listarPlanes: vi.fn(), leerPlan: vi.fn(), crearPlan: vi.fn(), cambiarPlan: vi.fn(), resultadosPlan: vi.fn(),
  leerRutina: vi.fn(), guardarRutina: vi.fn(),
}));
vi.mock('../src/pantallas/ia/servicio', async original => ({
  ...await original<typeof import('../src/pantallas/ia/servicio')>(), ...api,
}));
const scope = 'd'.repeat(64);
const prenda: PrendaIA = {
  producto_id: '12345', nombre: 'Chaqueta de prueba', imagen: null, tipo: 'venta', motivo: 'Aparece en dos pedidos.', grabada: false,
  evidencia: { pedidos: 2, unidades: 2, comision_estimada_centavos: 100, comision_liquidada_centavos: null, videos: 1, fecha_limite_at: null },
  guion: { gancho: 'Mira la chaqueta', tomas: ['Muestra el frente'], texto: 'Este es el corte.', descripcion: 'Una chaqueta en detalle.' },
};
const alternativa: PrendaIA = { ...prenda, producto_id: '54321', nombre: 'Camiseta de prueba' };
const plan: PlanIA = {
  id: '9c022678-6941-453d-98c0-ece004cabb45', revision: 1, creado_at: 1800000000, actualizado_at: 1800000000,
  estado: 'borrador', objetivo: 'equilibrado', motor: 'reglas', minutos: 60, disponibles: 2, periodo_dias: 30,
  propuestas: [prenda], alternativas: [alternativa], historial: [{ accion: 'crear', fecha: 1800000000 }],
};
const rutina = { activa: false, hora_local: '08:00', minutos: 60, cantidad: 3, objetivo: 'equilibrado', zona_horaria: 'America/Mexico_City', revision: 0, ultimo_plan_id: null, ultima_fecha: null };
beforeEach(() => {
  vi.resetAllMocks();
  api.cuentaIA.mockResolvedValue(scope);
  api.listarPlanes.mockResolvedValue({ planes: [plan], siguiente: null });
  api.resultadosPlan.mockResolvedValue([]);
  api.leerRutina.mockResolvedValue(rutina);
  window.location.hash = '#/ia';
});
afterEach(() => { cleanup(); window.location.hash = ''; });

it('genera desde una prenda y reutiliza el identificador al reintentar una respuesta incierta', async () => {
  window.location.hash = '#/ia?producto=12345';
  api.crearPlan.mockRejectedValueOnce(new TypeError('red')).mockResolvedValueOnce(plan);
  render(createElement(PantallaIA));
  fireEvent.change(await screen.findByLabelText('Objetivo de la sesión'), { target: { value: 'ventas' } });
  fireEvent.change(screen.getByLabelText(/Cómo quieres grabarlo/), { target: { value: '  Sin mostrar mi cara.  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generar mi plan' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/conexión/);
  fireEvent.click(screen.getByRole('button', { name: 'Generar mi plan' }));
  await screen.findByRole('article', { name: 'Chaqueta de prueba' });
  expect(api.crearPlan.mock.calls[1]).toEqual(api.crearPlan.mock.calls[0]);
  expect(api.crearPlan.mock.calls[0]?.[2]).toMatchObject({ minutos: 60, objetivo: 'ventas', cantidad: 3, producto_id: '12345', enfoque: 'Sin mostrar mi cara.' });
  expect(screen.queryByRole('link', { name: 'Preparar publicación' })).toBeNull();
});

it('retiene la edición si otro dispositivo cambió la revisión y guarda con la revisión vigente', async () => {
  api.cambiarPlan.mockRejectedValueOnce(new ErrorEstudio(409, 'Revisión')).mockResolvedValueOnce({ ...plan, revision: 3 });
  api.leerPlan.mockResolvedValue({ ...plan, revision: 2 });
  render(createElement(PantallaIA));
  fireEvent.click(await screen.findByRole('button', { name: 'Editar guion' }));
  const modal = within(await screen.findByRole('dialog', { name: 'Editar guion' }));
  const campo = modal.getByLabelText('Descripción para TikTok') as HTMLTextAreaElement;
  fireEvent.change(campo, { target: { value: 'Mi propia descripción' } });
  fireEvent.click(modal.getByRole('button', { name: 'Guardar guion' }));
  await modal.findByRole('alert');
  expect(campo.value).toBe('Mi propia descripción');
  expect(api.leerPlan).toHaveBeenCalledExactlyOnceWith(scope, plan.id);
  fireEvent.click(modal.getByRole('button', { name: 'Guardar guion' }));
  await waitFor(() => expect(api.cambiarPlan).toHaveBeenCalledTimes(2));
  expect(api.cambiarPlan.mock.calls[1]?.[1].revision).toEqual(2);
  expect(api.cambiarPlan.mock.calls[1]?.[3]).toMatchObject({ accion: 'editar', producto_id: '12345', guion: { descripcion: 'Mi propia descripción' } });
});

it('sustituye la prenda elegida y permite preparar la publicación solo después de aprobar', async () => {
  const cambiado = { ...plan, revision: 2, propuestas: [alternativa], alternativas: [prenda] };
  api.cambiarPlan.mockResolvedValueOnce(cambiado).mockResolvedValueOnce({ ...cambiado, estado: 'aprobado', revision: 3 });
  render(createElement(PantallaIA));
  fireEvent.click(await screen.findByRole('button', { name: 'Cambiar prenda' }));
  const modal = within(await screen.findByRole('dialog', { name: 'Cambiar prenda' }));
  fireEvent.click(modal.getByRole('radio', { name: /Camiseta de prueba/ }));
  fireEvent.click(modal.getByRole('button', { name: 'Usar esta prenda' }));
  await screen.findByRole('article', { name: 'Camiseta de prueba' });
  expect(api.cambiarPlan.mock.calls[0]?.[3]).toEqual({ accion: 'sustituir', producto_id: '12345', reemplazo_id: '54321' });
  expect(screen.queryByRole('link', { name: 'Preparar publicación' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Aprobar plan' }));
  expect((await screen.findByRole('link', { name: 'Preparar publicación' })).getAttribute('href')).toBe('#/videos/publicar?producto=54321&plan=' + plan.id);
  expect(api.cambiarPlan.mock.calls[1]?.[3]).toEqual({ accion: 'aprobar' });
  expect(screen.queryByRole('button', { name: 'Cambiar prenda' })).toBeNull();
});

it('distingue una comisión no confirmada de cero y consulta las dos ventanas de resultados', async () => {
  api.listarPlanes.mockResolvedValue({ planes: [{ ...plan, estado: 'aprobado' }], siguiente: null });
  api.resultadosPlan.mockResolvedValue([{ producto_id: '12345', video_id: 'v1', estado: 'en_curso', desde_at: 1800000000,
    hasta_at: null, pedidos: 0, comision_estimada_centavos: null, comision_liquidada_centavos: 0 }]);
  render(createElement(PantallaIA));
  await screen.findByText('Por confirmar');
  expect(screen.getByText('$0.00')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Probar otra versión' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Período'), { target: { value: '14' } });
  await waitFor(() => expect(api.resultadosPlan).toHaveBeenLastCalledWith(scope, plan.id, 14));
});

it('activa el plan diario solamente al guardar hora y preferencias en la zona de México', async () => {
  api.guardarRutina.mockResolvedValue({ ...rutina, activa: true, hora_local: '09:35', minutos: 30, revision: 1 });
  render(createElement(PantallaIA));
  fireEvent.click(await screen.findByRole('button', { name: /Plan diario automático/ }));
  const panel = within(await screen.findByRole('form', { name: 'Configurar plan diario' }));
  const casilla = panel.getByRole('checkbox') as HTMLInputElement;
  expect(casilla.checked).toBe(false);
  fireEvent.click(casilla);
  fireEvent.change(panel.getByLabelText(/Hora de preparación/), { target: { value: '09:35' } });
  fireEvent.change(panel.getByLabelText('Tiempo disponible'), { target: { value: '30' } });
  expect(api.guardarRutina).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole('button', { name: 'Guardar rutina' }));
  expect((await panel.findByRole('status')).textContent).toMatch(/09:35.*Ciudad de México/);
  expect(api.guardarRutina).toHaveBeenCalledExactlyOnceWith(scope, {
    activa: true, hora_local: '09:35', minutos: 30, cantidad: 3, objetivo: 'equilibrado', revision: 0,
  });
});

it('propone otra grabación solo a partir de un video con resultados completos y conserva la prenda', async () => {
  api.listarPlanes.mockResolvedValue({ planes: [{ ...plan, estado: 'aprobado' }], siguiente: null });
  api.resultadosPlan.mockResolvedValue([{ producto_id: '12345', video_id: 'v1', estado: 'completo', desde_at: 1800000000,
    hasta_at: 1800604800, pedidos: 2, comision_estimada_centavos: null, comision_liquidada_centavos: 1500 }]);
  api.crearPlan.mockResolvedValue(plan);
  render(createElement(PantallaIA));
  fireEvent.click(await screen.findByRole('button', { name: 'Probar otra versión' }));
  fireEvent.click(screen.getByRole('button', { name: 'Generar mi plan' }));
  await waitFor(() => expect(api.crearPlan).toHaveBeenCalledTimes(1));
  expect(api.crearPlan.mock.calls[0]?.[2]).toEqual({ minutos: 60, cantidad: 3, objetivo: 'equilibrado', producto_id: prenda.producto_id });
});

it('conserva el orden del cursor por creación aunque un plan antiguo se haya editado hoy', async () => {
  const antiguo = { ...plan, id: '2712826c-1643-40e3-a963-a37964a77479', creado_at: plan.creado_at - 86400,
    actualizado_at: plan.actualizado_at + 86400, objetivo: 'ventas' };
  api.listarPlanes.mockResolvedValueOnce({ planes: [plan], siguiente: plan.id }).mockResolvedValueOnce({ planes: [antiguo], siguiente: null });
  render(createElement(PantallaIA));
  fireEvent.click(await screen.findByRole('button', { name: 'Mis planes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Ver planes anteriores' }));
  const anterior = await screen.findByRole('button', { name: /Priorizar comisiones/ });
  const lista = within(anterior.closest('ul')!);
  expect(lista.getAllByRole('button').map(b => b.textContent)).toEqual([
    expect.stringContaining('Equilibrar ventas y muestras'), expect.stringContaining('Priorizar comisiones'),
  ]);
  expect(api.listarPlanes).toHaveBeenLastCalledWith(scope, plan.id);
});

it('recupera el plan que terminó mientras el estudio estaba oculto y permite otra acción', async () => {
  window.location.hash = '#/ia?producto=12345';
  let completar!: (p: PlanIA) => void;
  api.crearPlan.mockReturnValue(new Promise<PlanIA>(resolve => { completar = resolve; }));
  const actividad = (mode: 'visible' | 'hidden') => createElement(Activity, { mode }, createElement(PantallaIA));
  const vista = render(actividad('visible'));
  fireEvent.click(await screen.findByRole('button', { name: 'Generar mi plan' }));
  vista.rerender(actividad('hidden'));
  await act(async () => { completar(plan); });
  vista.rerender(actividad('visible'));
  await screen.findByRole('article', { name: 'Chaqueta de prueba' });
  const nuevo = screen.getByRole<HTMLButtonElement>('button', { name: 'Nuevo plan' });
  expect(nuevo.disabled).toBe(false);
  fireEvent.click(nuevo);
  await screen.findByRole('button', { name: 'Generar mi plan' });
  expect(api.crearPlan).toHaveBeenCalledTimes(1);
});

it('conserva las preferencias diarias sin guardar cuando se vuelve del segundo plano', async () => {
  const actividad = (mode: 'visible' | 'hidden') => createElement(Activity, { mode }, createElement(PantallaIA));
  const vista = render(actividad('visible'));
  fireEvent.click(await screen.findByRole('button', { name: /Plan diario automático/ }));
  fireEvent.click(await screen.findByLabelText('Preparar un borrador cada día'));
  fireEvent.change(screen.getByLabelText(/Hora de preparación/), { target: { value: '10:15' } });
  vista.rerender(actividad('hidden'));
  vista.rerender(actividad('visible'));
  expect(await screen.findByDisplayValue('10:15')).toBeTruthy();
  expect(api.leerRutina).toHaveBeenCalledTimes(1);
  expect(api.guardarRutina).not.toHaveBeenCalled();
});
