import { describe, expect, it } from 'vitest';
import { identificarPublicacion } from './publicacion';

describe('Enlace público de TikTok', () => {
  it('identifica una publicación y descarta los parámetros de compartición', () => {
    expect(identificarPublicacion(' https://tiktok.com/@cuenta.1/video/12345/?lang=es#reproductor '))
      .toEqual({ id: '12345', url: 'https://www.tiktok.com/@cuenta.1/video/12345' });
    expect(identificarPublicacion('https://www.tiktok.com/share/video/12345')?.id).toBe('12345');
  });
  it.each(['', 'https://example.org/@cuenta/video/123', 'https://www.tiktok.com.example.org/@cuenta/video/123',
    'https://nombre@www.tiktok.com/@cuenta/video/123', 'http://www.tiktok.com/@cuenta/video/123',
    'https://www.tiktok.com:8443/@cuenta/video/123', 'https://www.tiktok.com/@cuenta/video/123/mas',
    'https://www.tiktok.com/@cuenta/video/no-es-id', 'https://vm.tiktok.com/abc'])('rechaza %s', url => {
    expect(identificarPublicacion(url)).toBeNull();
  });
});
