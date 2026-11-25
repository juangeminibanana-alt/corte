import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReproductorTikTok, TOPE_CARGA_MS } from '../src/componentes/ReproductorTikTok';
import { enlacePublicacionTikTok } from '../src/plataforma/sistema';

const id = '7699947439037435166';
const origen = 'https://www.tiktok.com';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function abrir() {
  render(createElement(ReproductorTikTok, { contentId: id, titulo: 'Video en prueba', alAbrirFuera: vi.fn() }));
  fireEvent.click(screen.getByRole('button', { name: 'Reproducir aquí' }));
  return screen.getByTitle('Video en prueba') as HTMLIFrameElement;
}

it('en Android abre la Activity interna con la publicación confirmada, sin navegar a la colección', () => {
  const reproducirPublicacionTikTok = vi.fn(() => true);
  vi.stubGlobal('CreatorHubAndroid', { reproducirPublicacionTikTok });
  const enlace = origen + '/@creadora/video/' + id;
  const hash = window.location.hash;
  render(createElement(ReproductorTikTok, { contentId: id, enlace, titulo: 'Publicación', alAbrirFuera: vi.fn() }));
  fireEvent.click(screen.getByRole('button', { name: 'Reproducir aquí' }));
  expect(reproducirPublicacionTikTok).toHaveBeenCalledWith(id, enlace);
  expect(document.querySelector('iframe')).toBeNull();
  expect(window.location.hash).toBe(hash);
});

it('el permiso que cambia antes de pulsar no abre la Activity y deja disponible el enlace oficial', async () => {
  const reproducirPublicacionTikTok = vi.fn(() => true), alAbrirFuera = vi.fn();
  vi.stubGlobal('CreatorHubAndroid', { reproducirPublicacionTikTok });
  let resolver!: (v: boolean) => void;
  const verificar = vi.fn(() => new Promise<boolean>(f => { resolver = f; }));
  render(createElement(ReproductorTikTok, { contentId: id, titulo: 'Publicación', alAbrirFuera, verificar }));
  const boton = screen.getByRole('button', { name: 'Reproducir aquí' });
  fireEvent.click(boton); fireEvent.click(boton);
  expect(verificar).toHaveBeenCalledTimes(1);
  await act(async () => { resolver(false); });
  expect(reproducirPublicacionTikTok).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir en TikTok' }));
  expect(alAbrirFuera).toHaveBeenCalledOnce();
});

function mensaje(iframe: HTMLIFrameElement, type: string, origin = origen, value?: unknown) {
  const evento = new MessageEvent('message', { data: { 'x-tiktok-player': true, type, value }, origin });
  Object.defineProperty(evento, 'source', { value: iframe.contentWindow });
  fireEvent(window, evento);
}

it('ofrece reintentar y abrir la publicación después de un HTML sin confirmación y acepta un ready tardío', () => {
  vi.useFakeTimers();
  const iframe = abrir();
  fireEvent.load(iframe);
  mensaje(iframe, 'onPlayerReady', 'https://example.org');
  act(() => { vi.advanceTimersByTime(TOPE_CARGA_MS + 1); });
  expect(screen.getByRole('button', { name: 'Abrir en TikTok' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  expect(screen.getByTitle('Video en prueba')).toBe(iframe);
  mensaje(iframe, 'onPlayerReady');
  expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  mensaje(iframe, 'onPlayerError', origen, { errorCode: 1001 });
  expect(screen.getByRole('alert').textContent).toContain('No se pudo reproducir');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(screen.getByTitle('Video en prueba')).not.toBe(iframe);
});

it('conserva los controles cuando el navegador bloquea solo la reproducción automática', () => {
  vi.useFakeTimers();
  const iframe = abrir();
  mensaje(iframe, 'onPlayerError', origen, { errorCode: 3002 });
  act(() => { vi.advanceTimersByTime(TOPE_CARGA_MS + 1); });
  expect(screen.getByTitle('Video en prueba')).toBe(iframe);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
});

it('abre la publicación correspondiente al ID aun si la API solo entrega el reproductor', () => {
  const canonica = origen + '/@entertainmenttonight/video/' + id;
  expect(enlacePublicacionTikTok(id, canonica)).toBe(canonica);
  for (const enlace of [null, origen + '/player/v1/' + id, canonica + '1', 'https://example.org/video/' + id]) {
    expect(enlacePublicacionTikTok(id, enlace)).toBe(origen + '/share/video/' + id);
  }
  expect(enlacePublicacionTikTok('../123', canonica)).toBeNull();
});
