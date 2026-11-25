import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GestionPublicacion } from '../src/pantallas/videos/GestionPublicacion';

const abrir = vi.hoisted(() => vi.fn());
vi.mock('../src/pantallas/videos/MarcoVideo', () => ({ useAbrirVideo: (url: string) => () => abrir(url) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each(['https://www.tiktok.com/@creador/video/12345', 'https://www.tiktok.com/video/12345'])('distingue abrir la publicación %s de confirmar su borrado', async (enlace) => {
  render(createElement(GestionPublicacion, { enlace }));
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar desde TikTok' }));
  const dialogo = await screen.findByRole('dialog', { name: 'Eliminar desde TikTok' });
  expect(abrir).not.toHaveBeenCalled();
  fireEvent.click(within(dialogo).getByRole('button', { name: 'Abrir video en TikTok' }));
  expect(abrir).toHaveBeenCalledExactlyOnceWith(enlace);
});

it('explica la audiencia aunque no exista un enlace seguro a la publicación', async () => {
  render(createElement(GestionPublicacion, { enlace: 'https://example.test/video/12345' }));
  expect(screen.queryByRole('button', { name: 'Eliminar desde TikTok' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Privacidad del video' }));
  const dialogo = await screen.findByRole('dialog', { name: 'Quién puede ver tu video' });
  expect(dialogo.textContent).toContain('disponible para todos');
  expect(within(dialogo).queryByRole('button', { name: 'Abrir video en TikTok' })).toBeNull();
  expect(abrir).not.toHaveBeenCalled();
});
