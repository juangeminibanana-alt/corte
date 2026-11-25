import type { CatalogoVideosResponse, EstadoDisplay, MuestraDetalleResponse, VideoCatalogo, VideoCatalogoDetalleResponse } from '@/contrato';

// Estas lecturas dependen de una autorización vigente. La copia sin conexión sirve a otras pantallas.
export async function leerEnLinea<T>(ruta: string, signal: AbortSignal): Promise<T> {
  const r = await fetch(ruta, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal });
  if (!r.ok || ['copia', 'sin_conexion'].includes(r.headers.get('X-CH-Fuente') ?? '')) throw new Error('sin_verificar');
  return await r.json() as T;
}

export type Feed = { estado: 'bloqueado' | 'conectar' | 'permiso' | 'cuenta' | 'sincronizar' | 'sync_error' | 'error' | 'cargando' } | {
  estado: 'listo'; usuario: string | null; videos: VideoCatalogo[];
};

export type PosicionFeed = { id: string | null; segundo: number };

export function impedimentoLectura(permiso: EstadoDisplay | undefined): 'conectar' | 'permiso' | null {
  if (!permiso?.conectada || permiso.estado !== 'conectada') return 'conectar';
  const ultima = permiso.ultima_sync;
  const denegado = ultima?.estado === 'sin_permiso' || ultima?.error?.codigo === 'permiso_faltante';
  return !Array.isArray(permiso.scopes) || !permiso.scopes.includes('video.list')
    || (denegado && ultima.at >= (permiso.conectada_at ?? 0)) ? 'permiso' : null;
}

export function videoPublicoDisplay(v: VideoCatalogo | undefined): boolean {
  return !!v && typeof v.content_id === 'string' && /^\d{1,22}$/.test(v.content_id) && v.publicacion === 'publico'
    && (v.origen === 'display' || v.origen === 'display_y_ventas');
}

/** Mismo criterio que Vista.misma_cuenta_display y usuario_normalizado del servicio. */
export function mismaCuentaTikTok(shop: string | null | undefined, display: string | null | undefined): boolean {
  const normalizar = (u: string | null | undefined) => typeof u === 'string' ? u.trim().replace(/^@/, '').toLowerCase() : '';
  const usuario = normalizar(shop);
  return /^[a-z0-9._]{1,128}$/.test(usuario) && usuario === normalizar(display);
}

export function publicacionDeLaCuenta(video: VideoCatalogo | undefined, permiso: EstadoDisplay | undefined,
  shop: string | null | undefined): boolean {
  if (!video || !videoPublicoDisplay(video) || impedimentoLectura(permiso)) return false;
  const display = permiso?.usuario?.username;
  // El servicio sólo devuelve orgánicos de la cuenta de Shop. Al cruzar ventas por ID, admite también
  // métricas históricas con cuenta desconocida o distinta: en ese caso se necesitan ambos nombres.
  if (video.origen === 'display' && (!shop || !display)) return true;
  return mismaCuentaTikTok(shop, display);
}

export async function confirmarVideoEnLinea(id: string, signal: AbortSignal): Promise<boolean> {
  if (!/^\d{1,22}$/.test(id)) return false;
  const [detalle, permiso] = await Promise.all([
    leerEnLinea<VideoCatalogoDetalleResponse>('/api/catalogo/videos/' + id, signal),
    leerEnLinea<EstadoDisplay>('/api/display/estado', signal),
  ]);
  if (detalle.video?.content_id !== id || !videoPublicoDisplay(detalle.video) || impedimentoLectura(permiso)) return false;
  // Los orgánicos ya confirman la pertenencia en la propia respuesta del servidor.
  if (detalle.video.origen === 'display') return true;
  const sesion = await leerEnLinea<{ cuenta?: { username?: string } | null }>('/api/session', signal);
  return mismaCuentaTikTok(sesion.cuenta?.username, permiso.usuario?.username);
}

export async function cargarFeed(signal: AbortSignal): Promise<Feed> {
  const permiso = await leerEnLinea<EstadoDisplay>('/api/display/estado', signal);
  if (!permiso || typeof permiso.conectada !== 'boolean' || typeof permiso.estado !== 'string'
    || !Array.isArray(permiso.scopes) || !permiso.scopes.every(s => typeof s === 'string')
    || (permiso.usuario != null && typeof permiso.usuario.username !== 'string' && permiso.usuario.username !== null)) {
    throw new Error('CUTGC no pudo comprobar el permiso de lectura de videos.');
  }
  const impedimento = impedimentoLectura(permiso);
  if (impedimento) return { estado: impedimento };
  const ultima = permiso.ultima_sync;
  const catalogo = await leerEnLinea<CatalogoVideosResponse>('/api/catalogo/videos?incluir=publicos&limite=2000&orden=publicado', signal);
  if (!catalogo || !Array.isArray(catalogo.items) || !(catalogo.display === null || (catalogo.display &&
    (typeof catalogo.display.misma_cuenta === 'boolean' || catalogo.display.misma_cuenta === null)))) {
    throw new Error('CUTGC no pudo comprobar el catálogo de videos.');
  }
  if (catalogo.display?.misma_cuenta === false) return { estado: 'cuenta' };
  if (catalogo.display?.misma_cuenta !== true) {
    if (ultima?.estado === 'error' || ultima?.estado === 'parcial') return { estado: 'sync_error' };
    return { estado: !ultima && !catalogo.display?.ultima_sync_at ? 'sincronizar' : 'cuenta' };
  }
  const videos = catalogo.items.filter(videoPublicoDisplay);
  if (videos.some(v => !Array.isArray(v.muestras_vinculadas) || (v.descripcion != null && typeof v.descripcion !== 'string'))) {
    throw new Error('CUTGC no pudo leer la ficha de un video.');
  }
  if (!videos.length) {
    if (!ultima && !catalogo.display.ultima_sync_at) return { estado: 'sincronizar' };
    if (ultima && (ultima.estado !== 'ok' || !ultima.completa)) return { estado: 'sync_error' };
  }
  return { estado: 'listo', usuario: permiso.usuario?.username ?? null, videos };
}

export type Prenda = { id: string; nombre: string; imagen: string | null; tienda: string | null; variante: string | null; fuente: 'venta' | 'muestra' };

export async function prendasDeVideo(v: VideoCatalogo, signal: AbortSignal): Promise<Prenda[]> {
  const detalle = await leerEnLinea<VideoCatalogoDetalleResponse>('/api/catalogo/videos/' + v.content_id, signal);
  if (detalle.video?.content_id !== v.content_id || detalle.video.publicacion !== 'publico' || detalle.video.origen === 'ventas') return [];
  const productos = new Map<string, Prenda>();
  const ventas = detalle.ventas?.video.content_id === v.content_id ? detalle.ventas.productos : [];
  for (const p of ventas) {
    if (p.product_id) productos.set(p.product_id, { id: p.product_id, nombre: p.titulo_corto || p.titulo || 'Producto ' + p.product_id,
      imagen: p.imagen, tienda: p.tienda_nombre, variante: null, fuente: 'venta' });
  }
  // El catálogo enlaza muestras por el content_id confirmado en su plan. Una muestra puede existir antes de la primera venta.
  const muestras = await Promise.allSettled([...new Set(detalle.video.muestras_vinculadas)].map(async id => {
    const { muestra } = await leerEnLinea<MuestraDetalleResponse>('/api/muestras/' + encodeURIComponent(id), signal);
    return muestra?.application_id === id ? muestra : null;
  }));
  for (const m of muestras) {
    if (m.status !== 'fulfilled' || !m.value?.producto?.product_id) continue;
    const p = m.value.producto;
    if (!productos.has(p.product_id)) productos.set(p.product_id, { id: p.product_id, nombre: p.titulo_corto || p.titulo || 'Producto ' + p.product_id,
      imagen: p.imagen, tienda: m.value.tienda?.nombre ?? null, variante: m.value.variante, fuente: 'muestra' });
  }
  if (!productos.size && muestras.some(m => m.status === 'rejected')) throw new Error('muestra_indisponible');
  return [...productos.values()];
}
