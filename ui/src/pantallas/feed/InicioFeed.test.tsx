import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VideoCatalogo } from '@/contrato';
import { epochDeFecha, fijarReloj } from '@/dominio';
import { InicioFeed } from './InicioFeed';
import type { Feed } from './cuenta';

const { consulta, sesion } = vi.hoisted(() => ({ consulta: vi.fn(), sesion: vi.fn() }));
vi.mock('@/datos', async original => ({ ...await original<typeof import('@/datos')>(), useConsulta: consulta, useSesion: sesion }));
const dia = { fecha: '2026-11-21', ventas_centavos: 45000, pedidos_validos: 2, comision_estimada_centavos: 3150 };
const video: VideoCatalogo = {
  content_id: '123', publicacion: 'publico', origen: 'display', descripcion: 'Cómo quedó la costura',
  portada: null, enlace: '', publicado_at: null, duracion_s: 74, vistas: 0, likes: null, comentarios: null,
  compartidos: null, metricas_at: null, ventas: null, muestras_vinculadas: [],
};
const actualizar = vi.fn();
const montar = (datos: Feed) => render(<InicioFeed datos={datos} actualizar={actualizar} />);

describe('Hoy del espacio del creador', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fijarReloj(() => epochDeFecha('2026-11-21', 10));
    sesion.mockReturnValue({ datos: { datos: { hay_datos: true }, conexion: { estado: 'conectada' } } });
    consulta.mockImplementation(clave => ({ datos: clave === 'dashboard' ? { actualidad: { hoy: dia } } : { items: [] } }));
  });
  afterEach(() => { cleanup(); fijarReloj(null); vi.unstubAllGlobals(); });

  it('ofrece el original oficial y el visor de CUTGC para cada publicación confirmada', () => {
    const primera = { ...video, enlace: 'https://www.tiktok.com/@autora/video/123?lang=es' };
    const segunda = { ...video, content_id: '456', vistas: null, descripcion: 'Terminación de la manga' };
    montar({ estado: 'listo', usuario: 'autora', videos: [primera, segunda] });
    const biblioteca = within(screen.getByRole('region', { name: 'Mis videos' }));
    const original = biblioteca.getByRole('link', { name: 'Ver original en TikTok: Cómo quedó la costura' });
    expect(original.getAttribute('href')).toBe('https://www.tiktok.com/player/v1/123?autoplay=1');
    expect(original.getAttribute('target')).toBe('_blank');
    expect(original.getAttribute('rel')).toContain('noopener');
    expect(biblioteca.getByRole('link', { name: 'Ver en CUTGC: Cómo quedó la costura' }).getAttribute('href')).toBe('#/inicio?video=123');
    fireEvent.click(biblioteca.getByText('Más publicaciones'));
    expect(biblioteca.getByRole('link', { name: 'Ver en CUTGC: Terminación de la manga' }).getAttribute('href')).toBe('#/inicio?video=456');
    expect(biblioteca.getByRole('link', { name: 'Ver original en TikTok: Terminación de la manga' }).getAttribute('href')).toBe('https://www.tiktok.com/player/v1/456?autoplay=1');
    expect(biblioteca.getByText('@autora')).toBeTruthy();
    expect(biblioteca.getAllByText('0 vistas')).toHaveLength(1);
    expect(biblioteca.getByRole('link', { name: 'Ver todos' }).getAttribute('href')).toBe('#/videos?segmento=todos');
    expect(document.querySelectorAll('img,video,iframe')).toHaveLength(0);
  });

  it('identifica la portada real y descarta una foto de producto o la portada de otro contenido', () => {
    const real = { ...video, portada: '/img/v/123?v=1' };
    const { rerender } = montar({ estado: 'listo', usuario: 'autora', videos: [real] });
    expect(screen.getByRole('img', { name: 'Portada de Cómo quedó la costura' }).getAttribute('src')).toContain('/img/v/123');
    expect(screen.getByText('Portada', { selector: 'figcaption' })).toBeTruthy();
    expect(document.querySelector('video,iframe')).toBeNull();
    for (const portada of ['/img/p/234', '/img/v/456']) {
      rerender(<InicioFeed datos={{ estado: 'listo', usuario: 'autora', videos: [{ ...real, portada }] }} actualizar={actualizar} />);
      expect(screen.queryByText('Portada', { selector: 'figcaption' })).toBeNull();
      expect(document.querySelector('img,video,iframe')).toBeNull();
      expect(screen.getByRole('link', { name: 'Ver original en TikTok: Cómo quedó la costura' })).toBeTruthy();
    }
  });

  it('muestra el fallo de apertura nativa y permite reintentar el mismo original', async () => {
    const abrir = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const respaldo = vi.fn().mockReturnValue(false);
    vi.stubGlobal('CreatorHubAndroid', { abrirVisorPublicacionTikTok: abrir, abrirExterno: respaldo });
    const enlace = 'https://www.tiktok.com/@autora/video/123';
    montar({ estado: 'listo', usuario: 'autora', videos: [{ ...video, enlace }] });
    const original = screen.getByRole('link', { name: 'Ver original en TikTok: Cómo quedó la costura' });
    fireEvent.click(original);
    expect((await screen.findByRole('alert')).textContent).toContain('Vuelve a intentarlo');
    expect(respaldo).toHaveBeenCalledWith(enlace);
    fireEvent.click(original);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(abrir.mock.calls).toEqual([['123', enlace], ['123', enlace]]);
    expect(respaldo).toHaveBeenCalledOnce();
  });

  it('mantiene la biblioteca y la entrada por enlace o archivo cuando no se ha verificado ningún original', () => {
    montar({ estado: 'listo', usuario: null, videos: [{ ...video, origen: 'ventas', publicacion: 'desconocido' }] });
    expect(screen.queryByRole('link', { name: /Ver original en TikTok|Ver en CUTGC:/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Videos con ventas' }).getAttribute('href')).toBe('#/videos');
    expect(screen.getByRole('link', { name: 'Ver todos' }).getAttribute('href')).toBe('#/videos?segmento=todos');
    expect(screen.getByRole('link', { name: 'Abrir un enlace o archivo' }).getAttribute('href')).toBe('#/ver-video');
  });

  it('mantiene separado un historial con ventas cuando falta lectura de videos públicos', () => {
    montar({ estado: 'conectar' });
    expect(screen.getByRole('link', { name: 'Videos con ventas' }).getAttribute('href')).toBe('#/videos');
    expect(screen.getByRole('link', { name: 'Revisar conexión de TikTok' }).getAttribute('href')).toBe('#/ajustes/metricas');
    expect(screen.queryByRole('link', { name: /^Ver original en TikTok/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Abrir un enlace o archivo' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Ventas de hoy' }).textContent).toContain('$450.00');
  });

  it.each([
    ['permiso', 'Falta el permiso para leer videos'],
    ['sincronizar', 'Tus videos esperan su primera sincronización'],
    ['sync_error', 'No se completó la sincronización'],
  ] as const)('explica %s y ofrece abrir la conexión sin anunciar una biblioteca vacía', (estado, titulo) => {
    montar({ estado });
    expect(screen.getByText(titulo)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Revisar conexión de TikTok' }).getAttribute('href')).toBe('#/ajustes/metricas');
    expect(screen.queryByText('Aún no hay videos públicos')).toBeNull();
  });

  it('conserva desconocido un importe pendiente y rotula una copia con su fecha efectiva', () => {
    consulta.mockImplementation(clave => clave === 'dashboard' ? { fuente: 'copia', datos: {
      actualidad: { hoy: { ...dia, fecha: '2026-11-20', ventas_centavos: null } },
    } } : { datos: { items: [] } });
    montar({ estado: 'listo', usuario: null, videos: [] });
    const resumen = within(screen.getByRole('region', { name: 'Ventas del 20 nov' }));
    expect(resumen.getByText('—')).toBeTruthy();
    expect(resumen.getByText(/Copia guardada · 20 nov/)).toBeTruthy();
    expect(resumen.queryByText('$0.00')).toBeNull();
  });

  it('no muestra ceros ni cifras antiguas mientras la cuenta carece de una primera sincronización', () => {
    sesion.mockReturnValue({ datos: { datos: { hay_datos: false, ultima_sync_ok_at: null }, conexion: { estado: 'conectada' } } });
    montar({ estado: 'listo', usuario: null, videos: [] });
    expect(screen.getByText('A la espera de ventas sincronizadas.')).toBeTruthy();
    expect(screen.queryByText('$450.00')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Videos con ventas' })).toBeNull();
    expect(consulta).toHaveBeenCalledWith('dashboard', { periodo: '30d' }, { activa: false });
  });

  it('enlaza la primera prenda programada hoy y omite las prendas pasadas o terminadas', () => {
    const muestra = { application_id: '12', grupo: 'por_vencer', avance: { etapa: 'planeada', fecha_planeada: dia.fecha }, producto: { titulo: 'Chaqueta de lino' } };
    const otras = [{ ...muestra, avance: { etapa: 'publicada', fecha_planeada: dia.fecha } }, { ...muestra, avance: { etapa: 'planeada', fecha_planeada: '2026-11-22' } }];
    consulta.mockImplementation(clave => ({ datos: clave === 'muestras' ? { items: [muestra, ...otras] } : { actualidad: { hoy: dia } } }));
    montar({ estado: 'cargando' });
    expect(screen.getByText('1 prenda en tu agenda')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Chaqueta de lino' }).getAttribute('href')).toBe('#/muestras/m/12');
  });

  it('mantiene independientes los reintentos del catálogo y de ventas', () => {
    const refrescar = vi.fn();
    consulta.mockImplementation(clave => clave === 'dashboard' ? { error: new Error('sin red'), refrescar } : { datos: { items: [] } });
    montar({ estado: 'error' });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar ventas' }));
    expect(refrescar).toHaveBeenCalledOnce();
    expect(actualizar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(actualizar).toHaveBeenCalledOnce();
  });

  it('abre la ficha de la prenda de vitrina cuando toca grabarla hoy sin muestra', () => {
    consulta.mockImplementation(clave => ({ datos: clave === 'plan' ? {items:[{id:'plan-1', product_id:'192',
      application_id:null, titulo:'Pantalón de vitrina', fecha_plan:dia.fecha, estado:'planeada'}]} :
      clave === 'dashboard' ? {actualidad:{hoy:dia}} : {items:[]} }));
    montar({estado:'cargando'});
    expect(screen.getByRole('link',{name:'Pantalón de vitrina'}).getAttribute('href')).toBe('#/productos/192');
    expect(screen.getByText('1 prenda en tu agenda')).toBeTruthy();
  });
});
