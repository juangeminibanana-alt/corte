import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ContextoOrigenConexiones } from '../src/nube/EnlaceConexion';
import { PublicacionesNube } from '../src/pantallas/ajustes/PublicacionesNube';
import type { EstadoPublicaciones } from '../src/pantallas/ajustes/publicacionesConexion';

const ruta = '/api/publicaciones/shop/conexion';
const scope = 'a'.repeat(64);
const estadoInicial: EstadoPublicaciones = {
  configurada: false, vinculada: false, scope_concedido: false,
  usuario_principal: 'pedidos_demo', usuario_publicacion: null, pendiente: null,
  redirect_uri: 'https://example.test/oauth/shop/publicaciones',
};

function servidor(estado: EstadoPublicaciones, responder: (url: string, body: unknown) => Response | Promise<Response>,
  leer = (): Response | Promise<Response> => Response.json(estado)): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    if (url === '/api/cloud/revision') return Response.json({ cache_scope: scope });
    const headers = new Headers(init.headers);
    expect(headers.get('X-Corte-Cache-Scope')).toBe(scope);
    if (url === ruta && init.method === 'GET') return leer();
    expect(init.method).toBe('POST');
    expect(headers.get('X-CH-Hub')).toBe('1');
    return responder(url, JSON.parse(String(init.body)));
  }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('un creador externo ve la espera o su autorización y nunca un formulario de claves', async () => {
  let estado = { ...estadoInicial };
  servidor(estado, () => { throw new Error('No se esperaba una escritura'); }, () => Response.json(estado));
  const vista = render(createElement(PublicacionesNube, { administrada: true }));
  await screen.findByText('En espera de TikTok');
  expect(screen.queryByLabelText('App secret de publicaciones')).toBeNull();
  vista.unmount();
  estado = { ...estado, configurada: true };
  render(createElement(PublicacionesNube, { administrada: true }));
  await screen.findByRole('button', { name: 'Autorizar CUTGC Publicaciones' });
  expect(screen.queryByRole('button', { name: 'Cambiar credenciales de publicaciones' })).toBeNull();
  expect(screen.queryByLabelText('App secret de publicaciones')).toBeNull();
});

it('envía las dos claves solo al configurar publicaciones y vacía el secreto incluso si falla', async () => {
  const post = vi.fn(() => Response.json({ error: { codigo: 'app_secret_invalido' } }, { status: 422 }));
  servidor({ ...estadoInicial }, post);
  render(createElement(PublicacionesNube));
  const clave = await screen.findByLabelText('App key de publicaciones');
  const secreto = screen.getByLabelText('App secret de publicaciones') as HTMLInputElement;
  expect(secreto.type).toBe('password');
  fireEvent.change(clave, { target: { value: 'clave-demo' } });
  fireEvent.change(secreto, { target: { value: 'secreto-demo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar credenciales de publicaciones' }));
  await screen.findByText('Revisa el App secret de CUTGC Publicaciones en Partner Center.');
  expect(post).toHaveBeenCalledExactlyOnceWith(ruta + '/configurar', { app_key: 'clave-demo', app_secret: 'secreto-demo' });
  expect((screen.getByLabelText('App secret de publicaciones') as HTMLInputElement).value).toBe('');
  expect(document.body.innerHTML).not.toContain('secreto-demo');
});

it('espera confirmación explícita de ambos perfiles después del regreso de TikTok', async () => {
  const estado = { ...estadoInicial, configurada: true };
  estado.pendiente = { id: 'pendiente-demo', usuario_principal: 'pedidos_demo', usuario_publicacion: 'videos_demo' };
  const post = vi.fn(() => {
    Object.assign(estado, { pendiente: null, vinculada: true, scope_concedido: true, usuario_publicacion: 'videos_demo' });
    return Response.json(estado);
  });
  servidor(estado, post);
  render(createElement(PublicacionesNube));
  const confirmar = await screen.findByRole('button', { name: 'Confirmar cuenta de publicaciones' });
  expect(screen.getByText('@pedidos_demo')).toBeTruthy();
  expect(screen.getByText('@videos_demo')).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(confirmar);
  await screen.findByText('Lista para publicar');
  expect(post).toHaveBeenCalledExactlyOnceWith(ruta + '/confirmar', { id: 'pendiente-demo', confirmar: true });
});

it('mantiene el scope revisado y pide actualizar ante un cambio de cuenta sin confirmar', async () => {
  const estado = { ...estadoInicial, configurada: true, pendiente: {
    id: 'pendiente-demo', usuario_principal: 'pedidos_demo', usuario_publicacion: 'videos_demo',
  } };
  const post = vi.fn(() => Response.json({ error: { codigo: 'cuenta_cambio' } }, { status: 409 }));
  servidor(estado, post);
  render(createElement(PublicacionesNube));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar cuenta de publicaciones' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Comprobar autorización'));
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Lista para publicar')).toBeNull();
});

it('desde el sitio secundario inicia Publicaciones en su propia sesión y rechaza una URL ajena a TikTok', async () => {
  const post = vi.fn(() => Response.json({ url: 'https://example.test/rechazado', expira_at: 123 }));
  servidor({ ...estadoInicial, configurada: true }, post);
  render(createElement(ContextoOrigenConexiones.Provider, { value: 'https://principal.example' }, createElement(PublicacionesNube)));
  fireEvent.click(await screen.findByRole('button', { name: 'Autorizar CUTGC Publicaciones' }));
  await screen.findByText('TikTok devolvió una dirección de autorización no válida.');
  expect(screen.queryByRole('link', { name: /sitio principal/ })).toBeNull();
  expect(post).toHaveBeenCalledExactlyOnceWith(ruta + '/autorizar', {});
});

it('requiere confirmación separada antes de desconectar solo publicaciones', async () => {
  const estado = { ...estadoInicial, configurada: true, vinculada: true, scope_concedido: true, usuario_publicacion: 'videos_demo' };
  const post = vi.fn(() => {
    Object.assign(estado, { vinculada: false, scope_concedido: false, usuario_publicacion: null });
    return Response.json(estado);
  });
  servidor(estado, post);
  render(createElement(PublicacionesNube));
  fireEvent.click(await screen.findByRole('button', { name: 'Desconectar publicaciones' }));
  const confirmar = await screen.findByRole('button', { name: 'Confirmar desconexión' });
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(confirmar);
  await screen.findByText('Sin vincular');
  expect(screen.getByText('@pedidos_demo')).toBeTruthy();
  expect(post).toHaveBeenCalledExactlyOnceWith(ruta + '/desconectar', { confirmar: true });
});

it('comprueba manualmente y al recuperar el foco sin pedir otro enlace', async () => {
  const estado = { ...estadoInicial, configurada: true };
  const post = vi.fn(() => Response.json({}));
  servidor(estado, post);
  render(createElement(PublicacionesNube));
  const comprobar = await screen.findByRole('button', { name: 'Comprobar autorización' });
  expect(screen.getByText(/tienes 10 minutos/)).toBeTruthy();
  fireEvent.click(comprobar);
  await screen.findByText(/TikTok todavía no ha enviado/);
  estado.pendiente = { id: 'desde-telefono', usuario_principal: 'pedidos_demo', usuario_publicacion: 'videos_demo' };
  fireEvent(window, new Event('focus'));
  await screen.findByText('Por confirmar');
  expect(screen.queryByText(/TikTok todavía no ha enviado/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Comprobar autorización' })).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
});

it('ignora lecturas anteriores y eventos de foco mientras guarda la confirmación', async () => {
  const estado = { ...estadoInicial, configurada: true, pendiente: {
    id: 'confirmacion-activa', usuario_principal: 'pedidos_demo', usuario_publicacion: 'videos_demo',
  } };
  let liberarLectura!: (r: Response) => void, liberarConfirmacion!: (r: Response) => void;
  const lecturaAntigua = Response.json(estado);
  const leer = vi.fn<() => Response | Promise<Response>>().mockImplementationOnce(() => Response.json(estado))
    .mockImplementationOnce(() => new Promise((resolve) => { liberarLectura = resolve; }))
    .mockImplementation(() => Response.json(estado));
  const post = vi.fn(() => new Promise<Response>((resolve) => { liberarConfirmacion = resolve; }));
  servidor(estado, post, leer);
  render(createElement(PublicacionesNube));
  const confirmar = await screen.findByRole('button', { name: 'Confirmar cuenta de publicaciones' });
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(leer).toHaveBeenCalledTimes(2));
  fireEvent.click(confirmar);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  fireEvent(window, new Event('focus'));
  expect(leer).toHaveBeenCalledTimes(2);
  Object.assign(estado, { vinculada: true, scope_concedido: true, pendiente: null, usuario_publicacion: 'videos_demo' });
  await act(async () => { liberarConfirmacion(Response.json(estado)); });
  await screen.findByText('Lista para publicar');
  await act(async () => { liberarLectura(lecturaAntigua); });
  expect(screen.queryByText('Por confirmar')).toBeNull();
  expect(screen.getByText('Lista para publicar')).toBeTruthy();
  expect(post).toHaveBeenCalledExactlyOnceWith(ruta + '/confirmar', { id: 'confirmacion-activa', confirmar: true });
});
