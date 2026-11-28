import { createElement, type RefObject } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolverRuta } from '../src/app/tablaRutas';
import { PantallaCrear } from '../src/pantallas/espacio/Espacio';
import { PantallaFeed } from '../src/pantallas/feed/PantallaFeed';
import { GestionPublicacion } from '../src/pantallas/videos/GestionPublicacion';
import { PantallaPublicidad } from '../src/pantallas/videos/Pauta';
import type { PosicionFeed } from '../src/pantallas/feed/cuenta';

const { android, ads, promover, original, copiar, cuenta } = vi.hoisted(() => ({
  android: vi.fn(), ads: vi.fn(), promover: vi.fn(), original: vi.fn(), copiar: vi.fn(), cuenta: vi.fn(),
}));
vi.mock('@/plataforma', async real => ({ ...await real<typeof import('@/plataforma')>(),
  esAndroid: android, abrirPanelTikTokAds: ads, abrirPromocionarTikTok: promover,
  abrirPublicacionTikTok: original, copiarTexto: copiar,
}));
vi.mock('@/app', async real => ({ ...await real<typeof import('@/app')>(), useParametro: () => ['12345'] }));
vi.mock('@/datos', async real => ({ ...await real<typeof import('@/datos')>(), useConsulta: () => ({ datos: { items: [] } }) }));
vi.mock('../src/pantallas/feed/useFeedCuenta', () => ({ useFeedCuenta: cuenta }));
vi.mock('../src/pantallas/feed/Reproduccion', () => ({
  Reproduccion: ({ posicion, id, cubierta }: { posicion: RefObject<PosicionFeed>; id: string; cubierta: boolean }) =>
    createElement('button', { 'data-testid': 'reproductor', 'data-id': id, 'data-cubierto': cubierta, 'data-tiempo': posicion.current.segundo,
      onClick: () => { posicion.current.segundo = 13; } }, 'Avanzar video de prueba'),
}));
const video = { content_id: '12345', descripcion: 'Vestido de prueba', enlace: 'https://www.tiktok.com/@creador/video/12345?tracking=x', muestras_vinculadas: [] };
const segundo = { ...video, content_id: '67890', descripcion: 'Blusa de prueba', enlace: null };
const listo = { datos: { estado: 'listo', videos: [video, segundo], usuario: 'creador' }, actualizar: vi.fn() };
beforeEach(() => {
  android.mockReturnValue(false); ads.mockResolvedValue(true); promover.mockResolvedValue(true); original.mockResolvedValue(true); copiar.mockResolvedValue(true);
  cuenta.mockReturnValue(listo);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('Pauta de videos', () => {
  it('abre los dos servicios por elección del creador y permite elegir un video propio desde Contenido', async () => {
    const inicio = render(createElement(PantallaCrear));
    expect(screen.getByRole('link', { name: /Publicidad en TikTok/ }).getAttribute('href')).toBe('#/crear/publicidad');
    expect(resolverRuta('/crear/publicidad').def?.exporta).toBe('PantallaPublicidad');
    inicio.unmount();
    render(createElement(PantallaPublicidad));
    expect(ads).not.toHaveBeenCalled();
    expect(promover).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Seleccionar uno de mis videos'), { target: { value: video.content_id } });
    expect(screen.getByText('ID 12345')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar enlace' }));
    expect(copiar).toHaveBeenCalledExactlyOnceWith('https://www.tiktok.com/@creador/video/12345');
    expect(await screen.findByText('Enlace copiado.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Promocionar' }));
    expect(promover).toHaveBeenCalledExactlyOnceWith();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Ads Manager' }));
    expect(ads).toHaveBeenCalledExactlyOnceWith();
  });
  it('en Android abre la publicación precisa y ofrece el portal para elegirla en el navegador', async () => {
    android.mockReturnValue(true);
    render(createElement(GestionPublicacion, { enlace: video.enlace, videoParaPauta: { id: video.content_id, titulo: video.descripcion } }));
    fireEvent.click(screen.getByRole('button', { name: 'Pautar video' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Pautar video' }));
    fireEvent.click(panel.getByRole('button', { name: 'Abrir video en TikTok' }));
    expect(original).toHaveBeenCalledExactlyOnceWith('12345', 'https://www.tiktok.com/@creador/video/12345');
    fireEvent.click(panel.getByRole('button', { name: 'Elegir video en la web' }));
    expect(promover).toHaveBeenCalledExactlyOnceWith();
  });
  it('indica fallos del navegador y permite copia manual con un enlace canónico', async () => {
    ads.mockResolvedValue(false); copiar.mockResolvedValue(false);
    render(createElement(PantallaPublicidad));
    fireEvent.change(screen.getByLabelText('Seleccionar uno de mis videos'), { target: { value: segundo.content_id } });
    fireEvent.click(screen.getByRole('button', { name: 'Copiar enlace' }));
    expect((await screen.findByLabelText('Copia el enlace del video') as HTMLInputElement).value).toBe('https://www.tiktok.com/share/video/67890');
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Ads Manager' }));
    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos abrir TikTok Ads Manager');
  });
  it('sin permiso vigente oculta las publicaciones y mantiene disponibles los portales', () => {
    cuenta.mockReturnValue({ datos: { estado: 'permiso' }, actualizar: vi.fn() });
    render(createElement(PantallaPublicidad));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(video.descripcion)).toBeNull();
    expect(screen.getByRole('button', { name: 'Abrir Ads Manager' })).toBeTruthy();
    render(createElement(GestionPublicacion, { enlace: video.enlace }));
    expect(screen.queryByRole('button', { name: 'Pautar video' })).toBeNull();
  });
  it('después de deslizar, conserva el video y el segundo al abrir y cerrar la pauta y al volver de TikTok', async () => {
    const vista = render(createElement(PantallaFeed));
    const area = screen.getByRole('region', { name: 'Videos de mi cuenta' });
    Object.defineProperty(area, 'clientHeight', { value: 580 });
    area.scrollTop = 580; fireEvent.scroll(area);
    expect(screen.getByTestId('reproductor').getAttribute('data-id')).toBe(segundo.content_id);
    fireEvent.click(screen.getByTestId('reproductor'));
    fireEvent.click(screen.getByRole('button', { name: 'Pautar video' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Pautar video' }));
    expect(panel.getByText('ID 67890')).toBeTruthy();
    expect(screen.getByTestId('reproductor').getAttribute('data-cubierto')).toBe('true');
    fireEvent.click(panel.getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.getByTestId('reproductor').getAttribute('data-cubierto')).toBe('false'));
    cuenta.mockReturnValue({ datos: { estado: 'cargando' }, actualizar: vi.fn() });
    vista.rerender(createElement(PantallaFeed));
    cuenta.mockReturnValue(listo); vista.rerender(createElement(PantallaFeed));
    expect(screen.getByTestId('reproductor').getAttribute('data-id')).toBe(segundo.content_id);
    expect(screen.getByTestId('reproductor').getAttribute('data-tiempo')).toBe('13');
  });
});
