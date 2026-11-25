import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { resolverRuta, TABLA_RUTAS } from '../src/app/tablaRutas';
import { BarraLateral } from '../src/raiz/BarraLateral';
import { PantallaFeed } from '../src/pantallas/feed/PantallaFeed';
import { ContextoCreador, enEspera } from '../src/nube/espacioCreador';
import { BarraInferior } from '../src/raiz/BarraInferior';
import { DESTINOS, destinoActivo, modoNav } from '../src/raiz/destinos';

import { ErrorVista } from '../src/pantallas/productos/Estados';
import { ErrorHub } from '../src/datos/errores';

vi.mock('@/datos', async real => ({
  ...await real<typeof import('@/datos')>(),
  useSesion: () => ({ datos: { datos: { hay_datos: false }, conexion: { estado: 'sin_conectar' } } }),
  useConsulta: () => ({ datos: { items: [] } }),
}));

vi.mock('../src/raiz/IndicadorSync', () => ({
  IndicadorSync: ({ android }: { android: boolean }) => createElement('span', { 'data-testid': 'indicador' }, android ? 'Android' : 'Windows'),
}));

afterEach(cleanup);

it('mantiene el chat y las pantallas de trabajo en el marco adecuado', () => {
  const chat = resolverRuta('/chat').def!;
  expect(chat.modulo).toBe('chat');
  expect(modoNav({ plataforma: 'windows', clase: 'expandida', completa: !!chat.completa, detalleMuestra: false })).toBe('lateral');
  expect(modoNav({ plataforma: 'android', clase: 'media', completa: !!chat.completa, detalleMuestra: false })).toBe('riel');
  expect(modoNav({ plataforma: 'android', clase: 'compacta', completa: !!chat.completa, detalleMuestra: false })).toBe('inferior');
});

it('ofrece los mismos cinco destinos y señala la sección de la conversación', () => {
  render(createElement(BarraInferior, { activo: destinoActivo('/chat'), insignias: {}, oculta: false }));
  const barra = within(screen.getByRole('navigation', { name: 'Navegación principal' }));
  expect(barra.getAllByRole('link').map(a => a.textContent)).toEqual(['Hoy', 'Contenido', 'Prendas', 'Ventas', 'Actividad']);
  expect(barra.getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(DESTINOS.map(d => '#' + d.a));
  expect(barra.getByRole('link', { name: 'Actividad' }).getAttribute('aria-current')).toBe('page');
});

it('mantiene todas las funciones de la cuenta dentro de un destino y reserva el feed para Inicio', () => {
  for (const ruta of TABLA_RUTAS.filter(r => !r.completa && !r.soloDev)) {
    expect(destinoActivo(ruta.patron), ruta.patron).not.toBeNull();
  }
  expect(resolverRuta('/inicio').def?.exporta).toBe('PantallaFeed');
  expect(resolverRuta('/hoy').def?.exporta).toBe('PantallaInicio');
  expect(destinoActivo('/muestras/avisos')).toBe('bandeja');
  expect(destinoActivo('/tendencias')).toBe('crear');
  expect(destinoActivo('/productos/987')).toBe('catalogo');
  expect(destinoActivo('/ventas/pedidos')).toBe('ventas');
  expect(destinoActivo('/notas')).toBe('bandeja');
  expect(destinoActivo('/hoy')).toBe('inicio');
  expect(destinoActivo('/ajustes/metricas')).toBe('perfil');
});

it('reintenta la consulta del catálogo si falta el listado y reserva el estado de producto inexistente para el detalle', () => {
  const alReintentar = vi.fn();
  const error = new ErrorHub('no_encontrado', 'No pudimos obtener la lista.', 404);
  const props = { error, titulo: 'No pudimos mostrar tus productos', alReintentar };
  const { rerender } = render(createElement(ErrorVista, props));
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(alReintentar).toHaveBeenCalledOnce();
  expect(screen.queryByText('Ver mis productos')).toBeNull();
  rerender(createElement(ErrorVista, { ...props, detalle: true }));
  expect(screen.getByRole('button', { name: 'Ver mis productos' })).toBeTruthy();
});

it('abre las tareas frecuentes desde escritorio y transmite la plataforma en el riel de tableta', () => {
  const props = { activo: 'ventas', insignias: {}, demo: false, ruta: '/ventas/pedidos' } as const;
  const { rerender } = render(createElement(BarraLateral, { ...props, modo: 'lateral', android: false }));
  const directos = within(screen.getByRole('list', { name: 'Accesos directos' }));
  expect(directos.getByRole('link', { name: 'Pedidos' }).getAttribute('aria-current')).toBe('page');
  for (const enlace of directos.getAllByRole('link')) {
    expect(resolverRuta(enlace.getAttribute('href')!).def).toBeTruthy();
  }
  rerender(createElement(BarraLateral, { ...props, modo: 'riel', android: true }));
  expect(screen.queryByRole('list', { name: 'Accesos directos' })).toBeNull();
  expect(screen.getByTestId('indicador').textContent).toBe('Android');
  expect(screen.getByRole('link', { name: 'Cuenta' }).getAttribute('href')).toBe('#/perfil');
});

it('el espacio pendiente de habilitación dirige a su actividad y mantiene la publicación disponible', () => {
  render(createElement(ContextoCreador.Provider, { value: enEspera }, createElement(PantallaFeed)));
  expect(screen.getByText('Lectura de videos pendiente')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Publicar video' }).getAttribute('href')).toBe('#/videos/publicar');
  expect(screen.queryByRole('button', { name: 'Actualizar' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Revisar conexión de TikTok' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Ver mi actividad' }));
  expect(window.location.hash).toBe('#/bandeja');
});
