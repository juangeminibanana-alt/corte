import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Reproduccion } from './Reproduccion';
import { TOPE_CARGA_MS } from '../../componentes/ReproductorTikTok';

const id = '7100000000000000001';
function preparar() {
  vi.useFakeTimers();
  const feedVideo = vi.fn();
  vi.stubGlobal('CreatorHubAndroid', { feedVideo });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const posicion = { current: { id, segundo: 0 } };
  render(<section data-ventana-feed=""><Reproduccion id={id} titulo="Vestido" cubierta={false} sonido={false} portada={null} enlace={null} posicion={posicion} /></section>);
  return { feedVideo, posicion };
}
const evento = (estado: string, segundo = 0) =>
  fireEvent(window, new CustomEvent('creatorhub-feed-player', { detail: { id, estado, segundo } }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('si llega avance temporal conserva el clip pasado el plazo aunque el proveedor omita ready', () => {
  const { feedVideo, posicion } = preparar();
  evento('tiempo', 3.5);
  act(() => { vi.advanceTimersByTime(TOPE_CARGA_MS * 2); });
  expect(screen.getByRole('button', { name: 'Pausar video' })).toBeTruthy();
  expect(posicion.current.segundo).toBe(3.5);
  fireEvent.click(screen.getByRole('button', { name: 'Pausar video' }));
  evento('tiempo', 3.6); // último cuadro en tránsito; sigue siendo posible volver a reproducir
  fireEvent.click(screen.getByRole('button', { name: 'Reproducir video' }));
  expect(JSON.parse(feedVideo.mock.lastCall![0])).toMatchObject({ accion: 'mostrar', play: true });
  fireEvent(window, new Event('creatorhub-reanudar'));
  expect(JSON.parse(feedVideo.mock.lastCall![0])).toMatchObject({ accion: 'mostrar', segundo: 3.6 });
});

it('si sólo se recibe ready sin reproducción ni pausa, ofrece reintentar y abrir la publicación oficial', () => {
  preparar();
  evento('listo');
  act(() => { vi.advanceTimersByTime(TOPE_CARGA_MS + 1); });
  expect(screen.getByRole('button', { name: 'Abrir en TikTok' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a cargar el video' }));
  expect(screen.getByRole('status').textContent).toBe('Cargando video…');
});
