import { entero, instante, listaDe, registro, solicitarDocumento, texto, textoONulo } from '../ia/apiEstudio';

export { cuentaIA as cuentaChat } from '../ia/servicio';

export type ResumenChat = { id: string; titulo: string; creado_at: number; actualizado_at: number; revision: number };
export type ImagenChat = { id: string; ancho: number; alto: number; mime: 'image/png' | 'image/jpeg' | 'image/webp' };
export type Mensaje = { rol: 'usuario' | 'asistente'; texto: string; creado_at: number; solicitud_id: string; producto_id: string | null; imagenes?: ImagenChat[] };
export type Pendiente = { solicitud_id: string; texto: string; producto_id: string | null; estado: 'procesando' | 'fallido' };
export type Chat = ResumenChat & { mensajes: Mensaje[]; pendiente: Pendiente | null };
export type Envio = { solicitud_id: string; revision: number; texto: string; producto_id?: string | null };
export type ProveedorChat = 'codex' | 'gemini';
export type Pagina = { conversaciones: ResumenChat[]; siguiente: string | null; principal?: string | null; proveedor?: ProveedorChat };

export class FalloChat extends Error {
  constructor(readonly status: number, readonly codigo: string, mensaje: string) { super(mensaje); }
}
export const mensajeFallo = (e: unknown): string => e instanceof Error && !(e instanceof TypeError)
  ? e.message : 'No se pudo conectar con CUTGC. Revisa tu conexión e inténtalo de nuevo.';

const base = '/api/ia/chats';
const fallo = (estado: number, codigo: string, mensaje: string) => new FalloChat(estado, codigo, mensaje);

function esResumen(v: unknown): v is ResumenChat {
  return registro(v) && texto(v.id) && texto(v.titulo) && entero(v.revision) && instante(v.creado_at) && instante(v.actualizado_at);
}
function esImagen(v: unknown): v is ImagenChat {
  return registro(v) && texto(v.id) && entero(v.ancho) && v.ancho > 0 && entero(v.alto) && v.alto > 0
    && (v.mime === 'image/png' || v.mime === 'image/jpeg' || v.mime === 'image/webp');
}
function esMensaje(v: unknown): v is Mensaje {
  return registro(v) && (v.rol === 'usuario' || v.rol === 'asistente') && texto(v.texto) && instante(v.creado_at)
    && texto(v.solicitud_id) && textoONulo(v.producto_id) && (v.imagenes === undefined || listaDe(v.imagenes, esImagen));
}
function esPendiente(v: unknown): v is Pendiente {
  return registro(v) && texto(v.texto) && texto(v.solicitud_id) && textoONulo(v.producto_id)
    && (v.estado === 'procesando' || v.estado === 'fallido');
}
function esChat(v: unknown): v is Chat {
  return registro(v) && listaDe(v.mensajes, esMensaje) && (v.pendiente === null || esPendiente(v.pendiente)) && esResumen(v);
}
function esPagina(v: unknown): v is Pagina {
  return registro(v) && listaDe(v.conversaciones, esResumen) && textoONulo(v.siguiente)
    && (v.proveedor === undefined || v.proveedor === 'codex' || v.proveedor === 'gemini')
    && (v.principal === undefined || textoONulo(v.principal));
}
export const listarChats = (scope: string, cursor?: string) =>
  solicitarDocumento(base + (cursor ? '?antes=' + encodeURIComponent(cursor) : ''), scope, undefined, esPagina, fallo);
function documento(scope: string, id: string, envio?: Envio) {
  return solicitarDocumento(base + '/' + encodeURIComponent(id), scope, envio,
    (v): v is Chat => esChat(v) && v.id === id, fallo);
}
export const abrirChat = (scope: string, id: string) => documento(scope, id);
export const enviarMensaje = (scope: string, id: string, envio: Envio) => documento(scope, id, envio);

export async function cargarImagenChat(scope: string, chat: string, imagen: Pick<ImagenChat, 'id' | 'mime'>, signal: AbortSignal): Promise<Blob> {
  // El interceptor GET nativo conserva los bytes en Android. El puente de fetchCorte sólo transmite JSON.
  const respuesta = await fetch('/api/ia/chats/' + encodeURIComponent(chat) + '/imagenes/' + encodeURIComponent(imagen.id), {
    headers: { Accept: imagen.mime, 'X-Corte-Cache-Scope': scope },
    credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
  });
  const mime = respuesta.headers.get('Content-Type')?.split(';')[0]?.trim();
  if (!respuesta.ok || mime !== imagen.mime || !['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
    throw new Error('No se pudo cargar la imagen.');
  }
  return respuesta.blob();
}
