import { useRef, useState, type MouseEvent } from 'react';
import { abrirOriginalTikTok, enlacePublicacionTikTok, esAndroid, esWindows } from '@/plataforma';

/** En web el enlace conserva la activación del usuario para abrir una pestaña normal. */
export function EnlaceOriginal({ id, enlace, titulo, className }: {
  id: string; enlace: string | null; titulo?: string; className?: string | undefined;
}) {
  const [error, setError] = useState(false);
  const abriendo = useRef(false);
  if (!enlacePublicacionTikTok(id, enlace)) return null;
  async function abrir(e: MouseEvent<HTMLAnchorElement>) {
    if (!esAndroid() && !esWindows()) return;
    e.preventDefault();
    if (abriendo.current) return;
    abriendo.current = true;
    setError(false);
    try { setError(!await abrirOriginalTikTok(id, enlace)); }
    catch { setError(true); }
    finally { abriendo.current = false; }
  }
  return <><a href={'https://www.tiktok.com/player/v1/' + id + '?autoplay=1'} onClick={abrir}
    target="_blank" rel="noopener noreferrer" className={className}
    aria-label={titulo ? 'Ver original en TikTok: ' + titulo : undefined}>Ver original en TikTok</a>
    {error && <span role="alert">No se pudo abrir la publicación. Vuelve a intentarlo.</span>}</>;
}
