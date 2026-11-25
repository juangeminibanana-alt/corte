import { fetchCorte } from '../../nube/servicio';
import { expirarSesionNube } from '../../nube/entorno';

export const periodos = ['1', '7', '30', '120'] as const;
export type Dias = (typeof periodos)[number];
export interface Hashtag {
  id: string;
  nombre: string;
  puesto: number | null;
  publicaciones: number | null;
  vistas: number | null;
  paises: string[];
}
export interface Video {
  id: string;
  enlace: string | null;
  reproductor: string | null;
  portada_url?: string | null;
  titulo?: string | null;
  autor?: string | null;
  vistas?: number | null;
  likes?: number | null;
  comentarios?: number | null;
  publicado_at?: number | null;
}
export interface VideoEnTendencia extends Video { puesto: number; hashtags: string[]; mejor_puesto: number }
export interface Lista<T> { items: T[]; actualizado_at?: number; refrescar_en_s?: number }
export type FichaVideo = Pick<Video, 'titulo' | 'autor' | 'portada_url' | 'publicado_at' | 'vistas' | 'likes' | 'comentarios'>;
export interface Seleccion { pais: 'MX' | 'US'; dias: Dias; vista: 'videos' | 'hashtags'; id: string | null; mercado: string | null }

const objeto = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const identificador = (x: unknown): x is string => typeof x === 'string' && /^\d{1,32}$/.test(x);
const paisValido = (x: unknown): x is string => typeof x === 'string' && /^[A-Z]{2}$/.test(x);
const conteo = (x: unknown): boolean => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
const esDia = (x: string | null): x is Dias => periodos.some(dia => dia === x);

export function seleccionTendencias(q: URLSearchParams): Seleccion {
  const dias = q.get('dias');
  const id = q.get('id');
  const mercado = q.get('mercado');
  const detalle = q.get('vista') !== 'videos' && identificador(id);
  const vista = detalle || q.get('vista') === 'hashtags' ? 'hashtags' : 'videos';
  return { pais: q.get('pais') === 'US' ? 'US' : 'MX', dias: esDia(dias) ? dias : vista === 'videos' ? '1' : '30', vista,
    id: detalle ? id : null, mercado: detalle && paisValido(mercado) ? mercado : null };
}

export function rutaTendencias(s: Seleccion, cambios: Partial<Seleccion>): string {
  const { pais, dias, vista, id, mercado } = { ...s, ...cambios };
  const q = new URLSearchParams({ pais, dias, vista });
  if (id) q.set('id', id);
  if (id && mercado) q.set('mercado', mercado);
  return '/tendencias?' + q.toString();
}

export function mercadoVideos(s: Seleccion, h: Hashtag): string | null {
  if (s.mercado && h.paises.includes(s.mercado)) return s.mercado;
  return h.paises.includes(s.pais) ? s.pais : null;
}

export function rutaApi(pais: string, dias: Dias, id?: string): string {
  const ruta = '/api/tendencias/hashtags' + (id ? '/' + encodeURIComponent(id) + '/videos' : '');
  return ruta + '?' + new URLSearchParams({ pais, dias });
}

function esHashtag(v: unknown): v is Hashtag {
  return objeto(v) && identificador(v.id) && typeof v.nombre === 'string' && v.nombre.trim().length > 0 &&
    conteo(v.puesto) && conteo(v.publicaciones) && conteo(v.vistas) && Array.isArray(v.paises) && v.paises.every(paisValido);
}

function esVideo(v: unknown): v is Video {
  return objeto(v) && identificador(v.id) && (typeof v.enlace === 'string' || v.enlace === null) &&
    (typeof v.reproductor === 'string' || v.reproductor === null);
}

export function rutaVideosEnTendencia(s: Seleccion): string {
  return '/api/tendencias/videos?' + new URLSearchParams({ pais: s.pais, dias: s.dias });
}

export async function cargarVideosEnTendencia(ruta: string, signal: AbortSignal): Promise<Lista<VideoEnTendencia>> {
  const datos = await solicitar(ruta, signal);
  const filas = datos.items;
  if (datos.fuente !== 'tiktok_discovery_hashtags' || !Array.isArray(filas) || !filas.every(v =>
    objeto(v) && esVideo(v) && Number.isInteger(v.puesto) && Number(v.puesto) > 0 &&
    Number.isInteger(v.mejor_puesto) && Number(v.mejor_puesto) > 0 && Array.isArray(v.hashtags) &&
    v.hashtags.length > 0 && v.hashtags.every(h => typeof h === 'string' && h.length > 0))) {
    throw new ErrorTendencias('No se pudo leer la lista de tendencias', 'CUTGC recibió una respuesta incompleta.');
  }
  return {
    items: filas as VideoEnTendencia[],
    ...(typeof datos.actualizado_at === 'number' && datos.actualizado_at > 0 && datos.actualizado_at < 1e11 ? { actualizado_at: datos.actualizado_at } : {}),
    ...(typeof datos.refrescar_en_s === 'number' && Number.isFinite(datos.refrescar_en_s) ? { refrescar_en_s: datos.refrescar_en_s } : {}),
  };
}

/** Se admiten únicamente enlaces HTTPS de TikTok antes de ofrecer una navegación al usuario. */
export function enlaceTikTok(enlace: string | null): string | null {
  if (!enlace) return null;
  try {
    const u = new URL(enlace);
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port &&
        (u.hostname === 'tiktok.com' || u.hostname.endsWith('.tiktok.com'))) return u.href;
  } catch { /* TikTok puede omitir el enlace público. */ }
  return null;
}

const estados: Record<string, string> = {
  tendencias_sin_configurar: 'Falta conectar TikTok Discovery',
  configuracion_pendiente: 'Falta configurar TikTok Discovery',
  conexion_tendencias_pendiente: 'Conecta tu cuenta de anunciante',
  anunciante_pendiente: 'Selecciona una cuenta de anunciante',
  sin_permiso_tiktok: 'Falta permiso para consultar tendencias',
  reautorizar_tiktok: 'La autorización de TikTok necesita renovarse',
  limite: 'TikTok alcanzó el límite de consultas',
};

export class ErrorTendencias extends Error {
  constructor(readonly titulo: string, detalle: string, readonly codigo = '') { super(detalle); }
}

export async function solicitar(ruta: string, signal: AbortSignal, cuerpo?: object): Promise<Record<string, unknown>> {
  const r = await fetchCorte(ruta, { method: cuerpo ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(cuerpo ? { 'X-CH-Hub': '1', 'Content-Type': 'application/json' } : {}) },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}), signal });
  const datos: unknown = await r.json().catch(() => null);
  signal.throwIfAborted();
  if (r.status === 401) {
    expirarSesionNube();
    throw new ErrorTendencias('Inicia sesión en CUTGC', 'Vuelve a entrar a tu espacio para consultar las tendencias.', 'sesion_invalida');
  }
  if (r.status === 404) {
    throw new ErrorTendencias('Servicio no disponible', 'El servidor de CUTGC no encontró esta consulta (404).', 'ruta_tendencias_ausente');
  }
  if (!r.ok || !objeto(datos)) {
    const error = objeto(datos) && objeto(datos.error) ? datos.error : null;
    const codigo = typeof error?.codigo === 'string' ? error.codigo : '';
    throw new ErrorTendencias(estados[codigo] ?? 'No se pudo consultar TikTok',
      typeof error?.mensaje === 'string' && error.mensaje ? error.mensaje : 'El servicio de tendencias de CUTGC no está disponible en este momento.', codigo);
  }
  return datos;
}

export async function cargarHashtags(ruta: string, signal: AbortSignal): Promise<Lista<Hashtag>> {
  const { items } = await solicitar(ruta, signal);
  if (!Array.isArray(items) || !items.every(esHashtag)) throw new ErrorTendencias('No se pudo leer el ranking', 'CUTGC recibió datos incompletos.');
  return { items };
}

export async function cargarVideos(ruta: string, signal: AbortSignal): Promise<Lista<Video>> {
  const { items } = await solicitar(ruta, signal);
  if (!Array.isArray(items) || !items.every(esVideo)) throw new ErrorTendencias('No se pudo leer la lista de videos', 'CUTGC recibió datos incompletos.');
  return { items };
}

export async function cargarFichaVideo(id: string, signal: AbortSignal): Promise<FichaVideo> {
  const ficha = await solicitar('/api/tendencias/videos/' + id + '/ficha', signal);
  const numero = (campo: string) => {
    const valor = ficha[campo];
    return typeof valor === 'number' && conteo(valor) ? valor : null;
  };
  return {
    titulo: typeof ficha.titulo === 'string' ? ficha.titulo.trim() : null,
    autor: typeof ficha.autor === 'string' ? ficha.autor.trim() : null,
    portada_url: ficha.portada_url === '/api/tendencias/videos/' + id + '/portada' ? ficha.portada_url : null,
    vistas: numero('vistas'), likes: numero('likes'), comentarios: numero('comentarios'), publicado_at: numero('publicado_at'),
  };
}
