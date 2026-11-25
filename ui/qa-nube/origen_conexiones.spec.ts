// @vitest-environment-options {"url":"https://secundario.example/"}
import { createElement, type ReactNode } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fijarModoNube, fijarClienteNativo } from '../src/nube/entorno';
import { AccesoNube } from '../src/nube/AccesoNube';
import { EnlaceConexion, origenDeConexiones } from '../src/nube/EnlaceConexion';
import { ConectarTikTokNube } from '../src/pantallas/ajustes/ConexionNube';
import { SeccionMetricas } from '../src/pantallas/ajustes/SeccionMetricas';
import { GestionVideosNube } from '../src/pantallas/ajustes/GestionVideosNube';
import { AjustesComunidad } from '../src/pantallas/comunidad/AjustesComunidad';
import { Conexion } from '../src/pantallas/tendencias/Conexion';

const principal = 'https://principal.example';
const scope = 'a'.repeat(64);
const display = { estado: 'sin_conectar', configurada: true, conectada: false, usuario: null, scopes: [], scopes_faltantes: [],
  conexion_pendiente: null, ultimo_error: null, ultima_sync: null, conectada_at: null };
const m = vi.hoisted(() => ({ plataforma: 'navegador', solicitar: vi.fn(), leer: vi.fn(), iniciar: vi.fn() }));
vi.mock('@/plataforma', async original => ({ ...await original<typeof import('@/plataforma')>(),
  infoPlataforma: () => ({ plataforma: m.plataforma }) }));
vi.mock('@/datos', async original => {
  const datos = await original<typeof import('@/datos')>();
  return { ...datos, useConsulta: () => ({ datos: display, refrescar: vi.fn() }), useSesion: () => ({ datos: { modo: 'real' } }),
    useSync: () => ({ puede: false, estado: {}, sincronizar: vi.fn() }), hub: { ...datos.hub, authLink: m.iniciar, displayConectar: m.iniciar } };
});
vi.mock('../src/datos/transporte', () => ({ obtenerTransporte: async () => ({ obtener: m.leer, pedir: m.iniciar }) }));
vi.mock('../src/nube/servicio', () => ({ fetchCorte: m.solicitar }));

const json = (datos: unknown) => new Response(JSON.stringify(datos), { headers: { 'Content-Type': 'application/json' } });
let origen: unknown;
beforeEach(() => {
  vi.resetAllMocks(); origen = principal; m.plataforma = 'navegador';
  localStorage.clear(); sessionStorage.clear();
  window.history.replaceState({}, '', '/?codigo=privado#/tendencias?conexion=1&state=no-transferir');
  const sesionCloud = () => ({ cloud: true, authenticated: true, owner_scope: scope, cache_scope: scope,
    espacio_creador: true, integraciones: { pedidos: true, metricas: true }, origen_conexiones: origen });
  vi.stubGlobal('fetch', vi.fn(async (ruta: string) => {
    if (ruta === '/api/cloud/session') return json(sesionCloud());
    if (ruta === '/api/native/session') return json({ native_client: true, platform: m.plataforma, authenticated: true,
      connected: true, offline: false, hay_copia: false });
    throw Error('Ruta inesperada: ' + ruta);
  }));
  m.leer.mockImplementation(async (ruta: string) => {
    if (ruta === '/api/cloud/session') return sesionCloud();
    if (ruta === '/api/display/estado') return { ...display, estado: 'conectada', conectada: true, scopes: ['video.list'] };
    throw Error('Lectura inesperada: ' + ruta);
  });
  m.solicitar.mockImplementation(async (ruta: string) => {
    if (ruta === '/api/cloud/revision') return json({ cache_scope: scope });
    if (ruta === '/api/comunidad/estado') {
      const permiso = { conectado: true, leer: true, responder: false };
      const conexion = { configurado: true, conectado: true, puede_configurar: false, redirect_uri: principal + '/oauth/comunidad' };
      return json({ canales: { comentarios: permiso, directos: permiso, compradores: permiso }, proveedores: { business: conexion, shop: conexion } });
    }
    if (ruta === '/api/tendencias/conexion/estado') return json({ configurado: true, conectado: true, anunciante_id: '134', anunciantes: ['134'], requiere_seleccion: false });
    throw Error('Solicitud inesperada: ' + ruta);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); fijarModoNube(false); fijarClienteNativo(false); });

function abrir(children: ReactNode) {
  return render(createElement(AccesoNube, { children }));
}
it('la sesión secundaria sólo ofrece enlaces canónicos de conexión y conserva las lecturas y comprobaciones', async () => {
  const pantallas = [ConectarTikTokNube, SeccionMetricas, GestionVideosNube, AjustesComunidad, Conexion];
  abrir(createElement('main', null, ...pantallas.map((Pantalla, i) =>
    createElement('section', { key: i, 'aria-label': 'superficie ' + i }, createElement(Pantalla, {})))));
  const esperados = [
    ['TikTok Shop', '/#/ajustes/tiktok', 0], ['la conexión de métricas', '/#/ajustes/metricas', 1],
    ['la gestión de videos', '/#/ajustes/metricas', 2], ['TikTok for Business', '/#/ajustes/comunidad', 3],
    ['TikTok Shop', '/#/ajustes/comunidad', 3], ['la conexión de tendencias', '/#/tendencias?conexion=1', 4],
  ] as const;
  for (const [nombre, ruta, i] of esperados) {
    const vista = within(await screen.findByRole('region', { name: 'superficie ' + i }));
    const link = await vista.findByRole('link', { name: 'Abrir ' + nombre + ' en el sitio principal' });
    expect(link.getAttribute('href')).toBe(principal + ruta);
    expect(link.getAttribute('target')).toBe('_blank'); expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  }
  expect(screen.queryByLabelText('Dirección de regreso')).toBeNull();
  expect(screen.queryByRole('button', { name: /Continuar en TikTok Shop|Conectar con TikTok|Autorizar gestión en TikTok|Reautorizar en|Renovar autorización en TikTok/ })).toBeNull();
  expect(screen.getAllByRole('button', { name: /Comprobar permiso/ }).length).toBeGreaterThan(0);
  expect(screen.getByText('134')).toBeTruthy();
  expect(m.iniciar).not.toHaveBeenCalled();
  expect(m.solicitar.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it.each(['android', 'windows', 'web sin origen', 'web en el sitio principal'])('mantiene la autorización local en %s', async plataforma => {
  if (plataforma.startsWith('web')) origen = plataforma.endsWith('principal') ? window.location.origin : undefined;
  else m.plataforma = plataforma;
  const accion = createElement('button', null, 'Autorizar aquí');
  abrir(createElement(EnlaceConexion, { destino: 'shop', nombre: 'TikTok Shop', children: accion }));
  expect(await screen.findByRole('button', { name: 'Autorizar aquí' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: /sitio principal/ })).toBeNull();
});

it('acepta sólo un origen HTTPS limpio sin rutas, credenciales ni parámetros', () => {
  expect(origenDeConexiones(principal + '/', 'https://secundario.example')).toBe(principal);
  expect(origenDeConexiones(principal, principal)).toBeNull();
  for (const valor of [null, {}, '', 'http://principal.example', 'https://cuenta@principal.example',
    principal + '/enlace', principal + '/?state=privado', principal + '/#/', principal + '?', principal + '#',
    principal + '/%2e', ' ' + principal, '//principal.example']) {
    expect(origenDeConexiones(valor, 'https://secundario.example')).toBeNull();
  }
});
