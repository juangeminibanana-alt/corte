import { Activity, createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PantallaChat } from '../src/pantallas/chat';
import { FalloChat, type Chat, type Envio } from '../src/pantallas/chat/servicio';
import { navegar } from '../src/app/navegacion';

const api = vi.hoisted(() => ({ cuentaChat: vi.fn(), listarChats: vi.fn(), abrirChat: vi.fn(), enviarMensaje: vi.fn(), copiarTexto: vi.fn() }));
vi.mock('../src/pantallas/chat/servicio', async orig => ({ ...await orig<typeof import('../src/pantallas/chat/servicio')>(), ...api }));
vi.mock('@/datos', async orig => ({ ...await orig<typeof import('@/datos')>(), useSesion: () => ({ datos: { cuenta: { username: 'test' } } }) }));
vi.mock('@/plataforma', async orig => ({ ...await orig<typeof import('@/plataforma')>(), copiarTexto: api.copiarTexto }));
vi.mock('../src/pantallas/chat/Prendas', async orig => ({ ...await orig<typeof import('../src/pantallas/chat/Prendas')>(),
  usePrendas: () => ({ prendas: [{ product_id: '1234', nombre: 'Chaqueta de prueba', imagen: null }], cargando: false, fallo: false, reintentar: vi.fn() }) }));
const scope = 'e'.repeat(64), uuid = '586880fd-64f1-4e68-8e26-bf0be2bfa039';
const base: Chat = { id: uuid, titulo: 'Rodaje con una chaqueta', creado_at: 1800000000, actualizado_at: 1800000001, revision: 0, mensajes: [], pendiente: null };
function turno(id: string, envio: Envio, prev: Chat = base): Chat {
  const comun = { solicitud_id: envio.solicitud_id, creado_at: 1800000001, producto_id: envio.producto_id ?? null };
  return { ...prev, id, revision: prev.revision + 1, pendiente: null, mensajes: [...prev.mensajes, { ...comun, rol: 'usuario', texto: envio.texto },
    { ...comun, rol: 'asistente', texto: '## Rodaje\n\n- **Abierta** sobre tu camiseta.\n- Ahora ciérrala.' }] };
}
beforeEach(() => { vi.resetAllMocks(); navegar('/chat'); api.cuentaChat.mockResolvedValue(scope);
  api.listarChats.mockResolvedValue({ conversaciones: [], siguiente: null }); api.copiarTexto.mockResolvedValue(true); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); navegar('/inicio'); });

it('crea, conserva los turnos, copia el guion y retoma la conversación guardada', async () => {
  let guardado = base;
  api.enviarMensaje.mockImplementation(async (_: string, id: string, envio: Envio) => (guardado = turno(id, envio, guardado)));
  api.abrirChat.mockImplementation(async () => guardado);
  api.listarChats.mockImplementation(async () => ({ conversaciones: guardado.revision ? [guardado] : [], siguiente: null }));
  render(createElement(PantallaChat));
  const escribir = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Mensaje' });
  expect(escribir().readOnly).toBe(true);
  await waitFor(() => expect((screen.getByRole('button', { name: 'Escribir un guion' }) as HTMLButtonElement).disabled).toBe(false));
  const campoInicial = escribir();
  expect(campoInicial.readOnly).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Escribir un guion' }));
  expect((escribir() as HTMLTextAreaElement).value).toMatch(/gancho/);
  expect(api.enviarMensaje).not.toHaveBeenCalled();
  const adjuntar = screen.getByRole('button', { name: 'Elegir una prenda' });
  expect(document.activeElement).toBe(escribir());
  expect(fireEvent.mouseDown(adjuntar)).toBe(false);
  fireEvent.click(adjuntar);
  const modal = await screen.findByRole('dialog', { name: 'Elegir una prenda' });
  fireEvent.click(within(modal).getByRole('button', { name: 'Chaqueta de prueba' }));
  fireEvent.change(escribir(), { target: { value: 'Un guion para mi prenda' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  expect(await screen.findByRole('heading', { name: 'Rodaje' })).toBeTruthy();
  expect(escribir()).toBe(campoInicial);
  expect(screen.getByText('Abierta').tagName).toBe('STRONG');
  fireEvent.click(screen.getByRole('button', { name: 'Copiar respuesta' })); await screen.findByText('Copiado');
  fireEvent.change(escribir(), { target: { value: 'Hazlo más corto' } }); fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  await waitFor(() => expect(screen.getAllByRole('article', { name: 'Respuesta de CUTGC' })).toHaveLength(2));
  const peticiones = api.enviarMensaje.mock.calls;
  for (const mensaje of screen.getAllByRole('article', { name: 'Tu mensaje' })) {
    expect(within(mensaje).getByRole('link', { name: 'Chaqueta de prueba' }).getAttribute('href')).toBe('#/productos/1234');
  }
  expect(peticiones[1]?.[1]).toBe(peticiones[0]?.[1]); expect(peticiones[1]?.[2]).toMatchObject({ revision: 1, producto_id: '1234' });
  fireEvent.click(screen.getByRole('button', { name: 'Empezar un chat nuevo' }));
  expect(await screen.findByRole('heading', { name: '¿Qué creamos hoy?' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir historial' }));
  fireEvent.click(await screen.findByRole('button', { name: /Rodaje con una chaqueta/ }));
  expect(await screen.findByText('Hazlo más corto')).toBeTruthy();
}, 20_000);

it('muestra la caída del modelo y reintenta el mismo turno sin duplicarlo', async () => {
  let pendiente: Chat['pendiente'] = null;
  api.enviarMensaje.mockImplementationOnce(async (_: string, _id: string, envio: Envio) => {
    pendiente = { solicitud_id: envio.solicitud_id, texto: envio.texto, producto_id: null, estado: 'fallido' };
    throw new FalloChat(503, 'ia_no_disponible', 'Gemini no pudo responder.');
  }).mockImplementationOnce(async (_: string, id: string, envio: Envio) => turno(id, envio));
  api.abrirChat.mockImplementation(async () => ({ ...base, pendiente }));
  render(createElement(PantallaChat));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Escribir un guion' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Quiero una idea' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Gemini');
  expect(screen.queryByRole('article', { name: 'Respuesta de CUTGC' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await screen.findByRole('article', { name: 'Respuesta de CUTGC' });
  expect(api.enviarMensaje.mock.calls[1]).toEqual(api.enviarMensaje.mock.calls[0]);
  expect(screen.queryByRole('article', { name: 'Tu mensaje pendiente' })).toBeNull();
});

it('recupera un turno pendiente al entrar desde su enlace', async () => {
  navegar('/chat?c=' + uuid);
  const envio = { texto: 'Retomar mi guion', solicitud_id: '8e7f712b-563b-4051-9360-fdc33315a272', producto_id: '1234', revision: 0 };
  api.abrirChat.mockResolvedValue({ ...base, pendiente: { ...envio, estado: 'fallido' } });
  api.enviarMensaje.mockResolvedValue(turno(uuid, envio));
  render(createElement(PantallaChat));
  const pendiente = await screen.findByRole('article', { name: 'Tu mensaje pendiente' });
  expect(within(pendiente).getByRole('link', { name: 'Chaqueta de prueba' }).getAttribute('href')).toBe('#/productos/1234');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await screen.findByRole('article', { name: 'Respuesta de CUTGC' });
  expect(api.enviarMensaje).toHaveBeenCalledExactlyOnceWith(scope, uuid, envio);
});

it('borra de la vista los contenidos privados si cambia la cuenta', async () => {
  navegar('/chat?c=' + uuid);
  api.abrirChat.mockResolvedValue(turno(uuid, { texto: 'Conversación privada A', solicitud_id: uuid, revision: 0 }));
  render(createElement(PantallaChat)); await screen.findByText('Conversación privada A');
  api.cuentaChat.mockResolvedValue('a'.repeat(64)); fireEvent(window, new Event('focus'));
  await waitFor(() => expect(screen.queryByText('Conversación privada A')).toBeNull());
  expect(window.location.hash).toBe('#/chat');
});

it('conserva el texto del creador si otro dispositivo tomó el turno', async () => {
  navegar('/chat?c=' + uuid);
  const original = turno(uuid, { texto: 'Primer turno', solicitud_id: uuid, revision: 0 });
  api.abrirChat.mockResolvedValueOnce(original).mockResolvedValue({ ...original, pendiente: {
    solicitud_id: '12f57cd9-4b46-4095-94c8-16112839e759', texto: 'Otra idea desde Android', producto_id: null, estado: 'procesando',
  } });
  api.enviarMensaje.mockRejectedValue(new FalloChat(409, 'en_proceso', 'Hay un turno en proceso.'));
  render(createElement(PantallaChat)); await screen.findByText('Primer turno');
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Mi propuesta desde Windows' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  await screen.findByText('Otra idea desde Android');
  expect((screen.getByLabelText('Mensaje') as HTMLTextAreaElement).value).toBe('Mi propuesta desde Windows');
});

it('entra en blanco, abre el hilo principal solo al elegirlo e incorpora un turno del escritorio', async () => {
  api.listarChats.mockResolvedValue({ conversaciones: [base], principal: uuid, proveedor: 'codex', siguiente: null });
  const origen = turno(uuid, { texto: 'Empecemos con mi chaqueta', solicitud_id: uuid, revision: 0 });
  api.abrirChat.mockResolvedValue(origen);
  render(createElement(PantallaChat));
  await screen.findByRole('heading', { name: 'Chat con Codex' });
  expect(screen.getByRole('heading', { name: '¿Qué creamos hoy?' })).toBeTruthy();
  expect(api.abrirChat).not.toHaveBeenCalled();
  expect(api.enviarMensaje).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir historial' }));
  fireEvent.click(await screen.findByRole('button', { name: /Rodaje con una chaqueta/ }));
  await screen.findByText('Empecemos con mi chaqueta');
  expect(screen.getByText('Chat con Codex')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Mi borrador' } });
  const segundo = turno(uuid, { texto: 'Otra idea desde Codex', solicitud_id: 'f62a80e0-3c12-4df5-ab2e-e7625919f9bc', revision: 1 }, origen);
  api.abrirChat.mockResolvedValue(segundo);
  fireEvent(document, new Event('visibilitychange'));
  await screen.findByText('Otra idea desde Codex');
  expect((screen.getByLabelText('Mensaje') as HTMLTextAreaElement).value).toBe('Mi borrador');
  fireEvent.click(screen.getByLabelText('Empezar un chat nuevo'));
  await screen.findByRole('heading', { name: '¿Qué creamos hoy?' });
  expect(screen.queryByText('Empecemos con mi chaqueta')).toBeNull();
});

const envioCodex: Envio = { texto: 'Un guion para la chaqueta', solicitud_id: uuid, revision: 0, producto_id: null };
it('inicia un hilo por prenda y al volver a la pestaña envía a un hilo distinto sin heredar el adjunto', async () => {
  navegar('/chat?producto=1234');
  api.listarChats.mockResolvedValue({ conversaciones: [base], principal: uuid, proveedor: 'codex', siguiente: null });
  api.enviarMensaje.mockImplementation(async (_: string, id: string, envio: Envio) => turno(id, envio));
  render(createElement(PantallaChat));
  await screen.findByRole('heading', { name: 'Chat con Codex' });
  expect(screen.getByText('Chaqueta de prueba')).toBeTruthy();
  expect(api.abrirChat).not.toHaveBeenCalled();
  expect(api.enviarMensaje).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Guion para la chaqueta' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  await screen.findByRole('article', { name: 'Respuesta de CUTGC' });
  const [, primero, envio] = api.enviarMensaje.mock.calls[0]!;
  expect(primero).not.toBe(uuid);
  expect(envio.producto_id).toBe('1234');
  expect(window.location.hash).toBe('#/chat?c=' + primero);
  act(() => navegar('/chat'));
  expect(screen.getByRole('heading', { name: '¿Qué creamos hoy?' })).toBeTruthy();
  expect(screen.queryByText('Guion para la chaqueta')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Quitar prenda' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Una idea diferente' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  await screen.findByRole('article', { name: 'Respuesta de CUTGC' });
  const [, segundo, otroEnvio] = api.enviarMensaje.mock.calls[1]!;
  expect(segundo).not.toBe(primero);
  expect(segundo).not.toBe(uuid);
  expect(otroEnvio.producto_id).toBeNull();
});

function chatCodex(estado: 'procesando' | 'fallido'): Chat {
  return { ...base, pendiente: { ...envioCodex, producto_id: null, estado } };
}
function prepararCodex(inicial: Chat) {
  navegar('/chat?c=' + uuid);
  api.listarChats.mockResolvedValue({ conversaciones: [base], principal: uuid, proveedor: 'codex', siguiente: null });
  api.abrirChat.mockResolvedValue(inicial);
  render(createElement(PantallaChat));
}

it('abre una imagen guardada en el hilo, permite reintentar la carga privada y libera la copia local al salir', async () => {
  const id = 'a8897ce6-b419-4423-9704-13141add7190';
  const guardado = turno(uuid, envioCodex);
  guardado.mensajes[1] = { ...guardado.mensajes[1]!, texto: '', imagenes: [{ id, mime: 'image/png', ancho: 1024, alto: 1536 }] };
  const peticion = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 404 }))
    .mockResolvedValueOnce(new Response(new Blob(['imagen de prueba'], { type: 'image/png' }), { headers: { 'Content-Type': 'image/png' } }));
  const crear = vi.fn(() => 'blob:imagen-privada'), liberar = vi.fn();
  vi.stubGlobal('fetch', peticion);
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal('URL', class extends URL { static createObjectURL = crear; static revokeObjectURL = liberar; });
  try {
    prepararCodex(guardado);
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar imagen' }));
    const vista = await screen.findByRole('button', { name: /Ampliar.*Imagen generada por Codex/ });
    expect(peticion).toHaveBeenLastCalledWith('/api/ia/chats/' + uuid + '/imagenes/' + id, expect.objectContaining({
      credentials: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Accept: 'image/png', 'X-Corte-Cache-Scope': scope },
    }));
    expect(within(vista).getByRole<HTMLImageElement>('img').src).toBe('blob:imagen-privada');
    expect(screen.queryByRole('button', { name: 'Copiar respuesta' })).toBeNull();
    fireEvent.click(vista);
    const visor = await screen.findByRole('dialog', { name: 'Imagen generada por Codex' });
    expect(within(visor).getByRole('img')).toBeTruthy();
    fireEvent.keyDown(visor, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(peticion).toHaveBeenCalledTimes(2);
    fireEvent(window, new Event('corte:sesion-cerrada'));
    await waitFor(() => expect(liberar).toHaveBeenCalledWith('blob:imagen-privada'));
    expect(screen.queryByRole('button', { name: /Ampliar/ })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('recoge una respuesta recuperada después de observar un fallo aunque se mantenga abierta la pantalla', async () => {
  prepararCodex(chatCodex('procesando'));
  await screen.findByText(/Esperando a Codex/);
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Mi próxima pregunta' } });
  vi.useFakeTimers();
  api.abrirChat.mockResolvedValue(chatCodex('fallido'));
  await act(async () => { fireEvent(document, new Event('visibilitychange')); });
  expect(screen.getByRole('alert').textContent).toContain('No se pudo terminar la respuesta');
  const lecturas = api.abrirChat.mock.calls.length;
  let entregar!: (h: Chat) => void;
  api.abrirChat.mockImplementationOnce(() => new Promise<Chat>(resolve => { entregar = resolve; }));
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  expect(api.abrirChat).toHaveBeenCalledTimes(lecturas + 1);
  await act(async () => { entregar(turno(uuid, envioCodex)); });
  expect(screen.getByRole('heading', { name: 'Rodaje' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByLabelText('Tu mensaje pendiente')).toBeNull();
  expect((screen.getByLabelText('Mensaje') as HTMLTextAreaElement).value).toBe('Mi próxima pregunta');
  expect(api.enviarMensaje).not.toHaveBeenCalled();
});

it('lee enseguida el turno recuperado al volver al primer plano desde un fallo guardado', async () => {
  prepararCodex(chatCodex('fallido'));
  await screen.findByRole('button', { name: 'Reintentar' });
  const lecturas = api.abrirChat.mock.calls.length;
  const oculta = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  expect(api.abrirChat).toHaveBeenCalledTimes(lecturas);
  api.abrirChat.mockResolvedValue(turno(uuid, envioCodex));
  oculta.mockReturnValue(false);
  await act(async () => { fireEvent(window, new Event('focus')); });
  expect(screen.getByRole('article', { name: 'Respuesta de CUTGC' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  expect(api.enviarMensaje).not.toHaveBeenCalled();
});

it('conserva el envío local ambiguo y el borrador hasta que se confirme su id', async () => {
  prepararCodex(base);
  await screen.findByRole('heading', { name: '¿Qué creamos hoy?' });
  await screen.findByText('Chat con Codex');
  api.enviarMensaje.mockRejectedValueOnce(new TypeError('Conexión interrumpida'));
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Mi idea sin confirmar' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  await screen.findByRole('button', { name: 'Reintentar' });
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Un borrador aparte' } });
  const primerEnvio = api.enviarMensaje.mock.calls[0]![2] as Envio;
  api.abrirChat.mockResolvedValue(turno(uuid, { ...envioCodex, solicitud_id: 'otra-solicitud' }));
  await act(async () => { fireEvent(document, new Event('visibilitychange')); });
  expect(screen.getByRole('article', { name: 'Tu mensaje pendiente' }).textContent).toBe('Mi idea sin confirmar');
  expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  expect(api.enviarMensaje).toHaveBeenCalledTimes(1);
  api.abrirChat.mockResolvedValue(turno(uuid, primerEnvio));
  await act(async () => { fireEvent(document, new Event('visibilitychange')); });
  expect(screen.getByRole('article', { name: 'Tu mensaje' }).textContent).toBe('Mi idea sin confirmar');
  expect(screen.getAllByRole('article', { name: 'Respuesta de CUTGC' })).toHaveLength(1);
  expect((screen.getByLabelText('Mensaje') as HTMLTextAreaElement).value).toBe('Un borrador aparte');
  expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  expect(api.enviarMensaje).toHaveBeenCalledTimes(1);
});

it('reconcilia al volver el primer turno aceptado en segundo plano sin volver a enviarlo', async () => {
  api.listarChats.mockResolvedValue({ conversaciones: [], siguiente: null, proveedor: 'codex' });
  let completar!: () => void;
  api.enviarMensaje.mockImplementation(async (_: string, id: string, envio: Envio) => {
    const respuesta = turno(id, envio);
    await new Promise<void>(resolve => { completar = resolve; });
    api.abrirChat.mockResolvedValue(respuesta);
    return respuesta;
  });
  const actividad = (mode: 'visible' | 'hidden') => createElement(Activity, { mode }, createElement(PantallaChat));
  const vista = render(actividad('visible'));
  await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>('Mensaje').readOnly).toBe(false));
  fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Mi guion de prueba' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
  vista.rerender(actividad('hidden'));
  await act(async () => { completar(); });
  vista.rerender(actividad('visible'));
  await act(async () => { fireEvent(window, new Event('focus')); });
  await screen.findByRole('article', { name: 'Respuesta de CUTGC' }, { timeout: 4000 });
  expect(screen.getByRole('article', { name: 'Tu mensaje' }).textContent).toBe('Mi guion de prueba');
  expect(api.enviarMensaje).toHaveBeenCalledTimes(1);
});
