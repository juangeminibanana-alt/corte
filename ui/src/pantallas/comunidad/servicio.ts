import { fetchCorte } from '../../nube/servicio';
import { expirarSesionNube } from '../../nube/entorno';
import type { FotoRespuesta } from './fotoRespuesta';

export const CANALES = ['comentarios', 'directos', 'compradores'] as const;
export type Canal = (typeof CANALES)[number];
export type Proveedor = 'business' | 'shop';
export const NOMBRES: Record<Canal, string> = {
  comentarios: 'Comentarios de videos', directos: 'Mensajes directos', compradores: 'Chat de compradores',
};
export const PROVEEDORES = { business: 'TikTok for Business', shop: 'TikTok Shop' };
export interface Permiso { conectado: boolean; leer: boolean; responder: boolean; responder_imagen?: boolean }
export interface Conexion {
  conectado: boolean; configurado: boolean; puede_configurar: boolean; redirect_uri: string; requiere_tienda?: boolean;
}
export interface Estado { canales: Record<Canal, Permiso>; proveedores: Record<Proveedor, Conexion> }
export interface Item { id: string; titulo: string; texto: string; portada_url?: string | null; imagen_url?: string | null; respuestas?: number; comentarios?: number; propio?: boolean; puede_responder?: boolean; fecha?: number; tipo?: string }
export interface Pagina { items: Item[]; cursor: string | null }
export interface Tienda { id: string; nombre: string; region: string }
const objeto = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const invalido = (): Error => new Error('CUTGC recibió una respuesta incompleta. Actualiza para volver a consultar.');

export class LimiteTikTok extends Error {
  constructor(mensaje: string, readonly esperaMs: number) { super(mensaje); }
}

async function solicitar(ruta: string, signal: AbortSignal, scope?: string, cuerpo?: object): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const respuesta = await fetchCorte(ruta, {
    method: cuerpo === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'same-origin',
    redirect: 'error', signal,
    headers: { Accept: 'application/json', ...(scope ? { 'X-Corte-Cache-Scope': scope } : {}),
      ...(cuerpo ? { 'Content-Type': 'application/json', 'X-CH-Hub': '1' } : {}) },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  });
  const datos: unknown = await respuesta.json().catch(() => null);
  signal.throwIfAborted();
  if (respuesta.status === 401) {
    expirarSesionNube();
    throw new Error('Vuelve a entrar a CUTGC para abrir la bandeja.');
  }
  if (!respuesta.ok) {
    const error = objeto(datos) && objeto(datos.error) ? datos.error : null;
    const mensaje = error && typeof error.mensaje === 'string' ? error.mensaje : 'No se pudo completar la solicitud de comunidad.';
    if (respuesta.status === 429) {
      const espera = respuesta.headers.get('Retry-After');
      const milisegundos = espera && /^\d+$/.test(espera) ? Number(espera) * 1000 : Date.parse(espera ?? '') - Date.now();
      throw new LimiteTikTok(mensaje, Number.isFinite(milisegundos) ? Math.max(0, milisegundos) : 0);
    }
    if (scope && ruta !== '/api/comunidad/estado' && error && ['cuenta_cambio_sin_aplicar', 'reautorizar_comunidad'].includes(String(error.codigo))) {
      window.dispatchEvent(new Event('cutgc:comunidad-cuenta'));
    }
    throw new Error(mensaje);
  }
  if (!objeto(datos)) throw invalido();
  return datos;
}

export async function cargarEstado(signal: AbortSignal): Promise<{ scope: string; estado: Estado }> {
  const { cache_scope: scope } = await solicitar('/api/cloud/revision', signal);
  if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) throw new Error('Entra a tu espacio de CUTGC para consultar los permisos.');
  const { canales, proveedores } = await solicitar('/api/comunidad/estado', signal, scope);
  if (!objeto(canales) || !objeto(proveedores)) throw invalido();
  for (const canal of CANALES) {
    const p = canales[canal];
    if (!objeto(p) || ['conectado', 'leer', 'responder'].some(k => typeof p[k] !== 'boolean')) throw invalido();
  }
  for (const clave of ['business', 'shop']) {
    const p = proveedores[clave];
    if (!objeto(p) || ['conectado', 'configurado', 'puede_configurar'].some(k => typeof p[k] !== 'boolean') ||
      typeof p.redirect_uri !== 'string') throw invalido();
  }
  return { scope, estado: { canales, proveedores } as unknown as Estado };
}

export function rutaHilos(canal: Canal, hilo?: string): string {
  return '/api/comunidad/' + canal + '/hilos' + (hilo ? '/' + encodeURIComponent(hilo) + '/mensajes' : '');
}

export async function cargarPagina(scope: string, ruta: string, cursor: string | null, signal: AbortSignal): Promise<Pagina> {
  const datos = await solicitar(ruta + (cursor ? (ruta.includes('?') ? '&' : '?') + new URLSearchParams({ cursor }) : ''), signal, scope);
  if (!Array.isArray(datos.items) || datos.items.some(i => !objeto(i) || typeof i.id !== 'string' || !i.id ||
    typeof i.titulo !== 'string' || typeof i.texto !== 'string') ||
    (datos.cursor != null && typeof datos.cursor !== 'string')) throw invalido();
  return { items: datos.items as Item[], cursor: datos.cursor || null };
}

export async function responder(scope: string, ruta: string, texto: string, comentario: string | null, signal: AbortSignal): Promise<void> {
  const r = await solicitar(ruta, signal, scope, { texto, ...(comentario ? { comentario_id: comentario } : {}) });
  if (r.ok !== true) throw new Error('CUTGC no pudo confirmar el envío.');
}

export async function responderConFoto(scope: string, ruta: string, comentario: string, foto: FotoRespuesta, signal: AbortSignal) {
  const r = await solicitar(ruta + '/foto', signal, scope, {
    comentario_id: comentario, solicitud_id: foto.solicitudId, imagen: { mime: foto.mime, base64: foto.base64 },
  });
  if (r.ok !== true) throw new Error('CUTGC no pudo confirmar el envío.');
}

export async function autorizar(scope: string, proveedor: Proveedor, signal: AbortSignal): Promise<string> {
  const datos = await solicitar('/api/comunidad/' + proveedor + '/autorizar', signal, scope, {});
  if (typeof datos.url !== 'string') throw invalido();
  return datos.url;
}

export function configurar(scope: string, proveedor: Proveedor, datos: { app_key: string; app_secret: string; authorization_url: string }, signal: AbortSignal) {
  return solicitar('/api/comunidad/' + proveedor + '/configurar', signal, scope, datos);
}

export async function listarTiendas(scope: string, signal: AbortSignal): Promise<Tienda[]> {
  const datos = await solicitar('/api/comunidad/shop/tiendas', signal, scope);
  if (!Array.isArray(datos.items) || datos.items.some(t => !objeto(t) || typeof t.id !== 'string' ||
    typeof t.nombre !== 'string' || typeof t.region !== 'string')) throw invalido();
  return datos.items as Tienda[];
}

export function elegirTienda(scope: string, id: string, signal: AbortSignal) {
  return solicitar('/api/comunidad/shop/tienda', signal, scope, { id });
}

export function desconectar(scope: string, proveedor: Proveedor, signal: AbortSignal) {
  return solicitar('/api/comunidad/' + proveedor + '/desconectar', signal, scope, {});
}

export function mensajeError(e: unknown): string {
  return e instanceof Error && !(e instanceof TypeError) && !(e instanceof DOMException)
    ? e.message : 'No pudimos contactar con CUTGC. Revisa la conexión.';
}
