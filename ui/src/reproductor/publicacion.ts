export function identificarPublicacion(valor: string): { id: string; url: string } | null {
  try {
    const u = new URL(valor.trim());
    if (u.protocol !== 'https:' || !['www.tiktok.com', 'tiktok.com'].includes(u.hostname) || u.port || u.username || u.password) return null;
    const publicacion = /^\/(?:@[\w.]+\/video|share\/video)\/(\d{1,22})\/?$/.exec(u.pathname);
    if (!publicacion?.[1]) return null;
    return { id: publicacion[1], url: 'https://www.tiktok.com' + u.pathname.replace(/\/$/, '') };
  } catch { return null; }
}
