import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { hoyLocal, sumarDias } from '@/dominio';
import { PARAMS_PENDIENTES } from '../../raiz/datosMarco';
import { fijarModoNube } from '../../nube/entorno';
import { PantallaBandeja, PantallaCrear, PantallaPerfil } from './Espacio';

const datos = vi.hoisted(() => ({ consulta: vi.fn(), sesion: vi.fn() }));
vi.mock('@/datos', async importar => ({
  ...await importar<typeof import('@/datos')>(), useConsulta: datos.consulta, useSesion: datos.sesion,
}));

afterEach(() => { cleanup(); fijarModoNube(false); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function destinos(titulo: string): Array<string | null> {
  const region = within(screen.getByRole('region', { name: titulo }));
  return region.getAllByRole('link').map(enlace => enlace.getAttribute('href'));
}

it('permite planificar una grabación, preparar el guion, publicar y consultar ambas vistas de la biblioteca', () => {
  datos.consulta.mockReturnValue({ datos: { items: [] } });
  render(<PantallaCrear />);
  expect(screen.getByRole('heading', { name: 'Contenido', level: 1 })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Publicar video' }).getAttribute('href')).toBe('#/videos/publicar');
  expect(destinos('Grabaciones pendientes')).toEqual(['#/muestras/agenda', '#/muestras/plan']);
  expect(screen.getByText('Todavía no hay prendas con fecha de grabación.')).toBeTruthy();
  expect(destinos('Planificar y grabar')).toEqual(['#/muestras/plan', '#/muestras/agenda', '#/muestras/sesion']);
  expect(destinos('Ideas y guiones')).toEqual(['#/tendencias', '#/ia']);
  expect(destinos('Biblioteca de videos')).toEqual(['#/videos?segmento=todos', '#/videos', '#/crear/publicidad']);
});

it('ordena las grabaciones pendientes por fecha y abre cada ficha desde la cola', () => {
  const hoy = hoyLocal();
  const muestra = (id: string, dias: number | null, etapa = 'planeada', grupo = 'por_vencer') => ({
    application_id: id, grupo, avance: { etapa, fecha_planeada: dias === null ? null : sumarDias(hoy, dias) },
    producto: { titulo: 'Prenda ' + id, product_id: id, imagen: null }, tienda: { nombre: 'Taller del centro' },
  });
  const items = [
    muestra('nueva', 1), muestra('anterior', -1), muestra('segunda', 3), muestra('hoy', 0),
    muestra('quinta', 4), muestra('grabada', 0, 'grabada'), muestra('sin fecha', null),
    muestra('archivada', -2, 'planeada', 'cumplida'),
  ];
  datos.consulta.mockReturnValue({ datos: { items } });
  render(<PantallaCrear />);
  expect(datos.consulta).toHaveBeenCalledWith('muestras', PARAMS_PENDIENTES);
  const region = within(screen.getByRole('region', { name: 'Grabaciones pendientes' }));
  const enlaces = within(region.getByRole('list')).getAllByRole('link');
  expect(enlaces.map(a => a.getAttribute('href'))).toEqual(['anterior', 'hoy', 'nueva', 'segunda'].map(id => '#/muestras/m/' + id));
  expect(enlaces[0]?.querySelector('time')?.getAttribute('datetime')).toBe(sumarDias(hoy, -1));
  expect(enlaces[0]?.textContent).toContain('Atrasada');
  expect(enlaces[1]?.textContent).toContain('Hoy');
  expect(enlaces[1]?.textContent).toContain('Prenda hoy');
  expect(region.getByRole('link', { name: 'Ver agenda' }).getAttribute('href')).toBe('#/muestras/agenda');
});

it('permite recuperar la agenda después de un error y reconoce la copia local', () => {
  const refrescar = vi.fn();
  datos.consulta.mockReturnValue({ cargando: true, refrescar });
  const { rerender } = render(<PantallaCrear />);
  expect(screen.getByText('Consultando grabaciones…')).toBeTruthy();
  datos.consulta.mockReturnValue({ error: new Error('Sin red'), refrescar });
  rerender(<PantallaCrear />);
  expect(screen.getByText('No pudimos cargar tus grabaciones.')).toBeTruthy();
  expect(screen.queryByText('Todavía no hay prendas con fecha de grabación.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(refrescar).toHaveBeenCalledOnce();
  const items = [{ application_id: '87', grupo: 'vencida', avance: { etapa: 'planeada', fecha_planeada: hoyLocal() },
    producto: { titulo: 'Bolso de lona' }, tienda: { nombre: 'Taller' } }];
  datos.consulta.mockReturnValue({ datos: { items }, fuente: 'copia' });
  rerender(<PantallaCrear />);
  expect(screen.getByText('Agenda guardada en este dispositivo')).toBeTruthy();
  expect(screen.getByRole('link', { name: /Bolso de lona/ }).getAttribute('href')).toBe('#/muestras/m/87');
  datos.consulta.mockReturnValue({ datos: { items }, error: new Error('Timeout'), refrescar });
  rerender(<PantallaCrear />);
  expect(screen.getByText('No pudimos actualizar las grabaciones. Mostramos la última lista disponible.')).toBeTruthy();
  expect(screen.getByText('Bolso de lona')).toBeTruthy();
});

it('abre recordatorios, notas y conversaciones desde Actividad aunque no haya pendientes', () => {
  datos.consulta.mockReturnValue({ cargando: false, datos: { items: [] } });
  render(<PantallaBandeja />);
  expect(screen.getByRole('heading', { name: 'Actividad', level: 1 })).toBeTruthy();
  expect(screen.getByText('No tienes recordatorios pendientes.')).toBeTruthy();
  expect(destinos('Recordatorios')).toEqual(['#/recordatorios']);
  expect(destinos('Seguimiento')).toEqual(['#/muestras/avisos', '#/notas']);
  expect(destinos('Conversaciones')).toEqual(['#/comunidad', '#/chat']);
});

it('reintenta la lectura y presenta los tres recordatorios activos de vencimiento más próximo', () => {
  const refrescar = vi.fn();
  datos.consulta.mockReturnValue({ error: new Error('Sin servicio'), refrescar });
  const { rerender } = render(<PantallaBandeja />);
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(refrescar).toHaveBeenCalledOnce();
  const items = [5, 4, 3, 2, 1].map(i => ({
    id: String(i), titulo: 'Recordatorio ' + i, vence_at: 1795543200 + i * 3600, estado: i === 1 ? 'hecho' : 'activo',
  }));
  datos.consulta.mockReturnValue({ datos: { items }, refrescar });
  rerender(<PantallaBandeja />);
  const grupo = within(screen.getByRole('region', { name: 'Recordatorios' }));
  const enlaces = within(grupo.getByRole('list')).getAllByRole('link');
  expect(enlaces.map(a => a.querySelector('strong')?.textContent)).toEqual(['Recordatorio 2', 'Recordatorio 3', 'Recordatorio 4']);
  expect(enlaces.every(a => a.getAttribute('href') === '#/recordatorios')).toBe(true);
  datos.consulta.mockReturnValue({ error: new Error('Sin conexión'), datos: { items }, refrescar });
  rerender(<PantallaBandeja />);
  expect(screen.getByText('No se pudo actualizar la lista.')).toBeTruthy();
  expect(screen.getByText('Recordatorio 2')).toBeTruthy();
});

it('concentra las conexiones y los ajustes de Cuenta sin iniciar consultas del catálogo de videos', () => {
  const leer = vi.fn();
  vi.stubGlobal('fetch', leer);
  fijarModoNube(true);
  datos.sesion.mockReturnValue({ datos: { cuenta: { username: 'taller', avatar: null } } });
  render(<PantallaPerfil />);
  expect(screen.getByRole('heading', { name: 'Cuenta', level: 1 })).toBeTruthy();
  expect(screen.getByRole('heading', { name: '@taller' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Revisar conexión de TikTok Shop' }).getAttribute('href')).toBe('#/ajustes/tiktok');
  expect(destinos('Conexiones')).toEqual(['#/ajustes/metricas', '#/ajustes/comunidad']);
  expect(destinos('Preferencias')).toEqual(['#/ajustes/apariencia', '#/ajustes/recordatorios', '#/ajustes/datos', '#/ajustes']);
  expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeTruthy();
  expect(leer).not.toHaveBeenCalled();
});

it('permite revisar la conexión y reintentar la identidad si falla la sesión', () => {
  const refrescar = vi.fn();
  datos.sesion.mockReturnValue({ error: new Error('Sin servicio'), refrescar });
  render(<PantallaPerfil />);
  expect(screen.getByText('No pudimos actualizar la cuenta.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(refrescar).toHaveBeenCalledOnce();
  expect(screen.getByRole('link', { name: 'Revisar conexión de TikTok Shop' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Permisos de comunidad' })).toBeNull();
});
