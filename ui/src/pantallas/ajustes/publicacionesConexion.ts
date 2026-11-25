import { expirarSesionNube } from '../../nube/entorno';
import { fetchCorte } from '../../nube/servicio';

const RUTA = '/api/publicaciones/shop/conexion';

export interface EstadoPublicaciones {
  configurada: boolean;
  vinculada: boolean;
  scope_concedido: boolean;
  usuario_principal: string | null;
  usuario_publicacion: string | null;
  pendiente: { id: string; usuario_principal: string | null; usuario_publicacion: string | null } | null;
  redirect_uri: string;
}

const objeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';
const nombre = (v: unknown): v is string | null => v === null || typeof v === 'string';

async function pedir(ruta: string, scope?: string, cuerpo?: unknown): Promise<unknown> {
  const r = await fetchCorte(ruta, {
    method: cuerpo === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
    redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: {
      Accept: 'application/json', ...(scope ? { 'X-Corte-Cache-Scope': scope } : {}),
      ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json', 'X-CH-Hub': '1' }),
    },
    ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
  });
  if (r.status === 401) { expirarSesionNube(); throw new Error('Vuelve a entrar a CUTGC para comprobar la conexión.'); }
  if (r.status === 403) throw new Error('Solo el propietario de CUTGC puede administrar esta conexión.');
  if (r.status === 409 || r.status === 422) {
    const detalles: unknown = await r.json().catch(() => null);
    const codigo = objeto(detalles) && objeto(detalles.error) ? detalles.error.codigo : '';
    if (codigo === 'app_key_en_uso') throw new Error('Usa las credenciales de la segunda app. Si ya está vinculada, desconecta publicaciones antes de cambiar sus claves.');
    if (codigo === 'app_key_invalida') throw new Error('Revisa la App key de CUTGC Publicaciones en Partner Center.');
    if (codigo === 'app_secret_invalido') throw new Error('Revisa el App secret de CUTGC Publicaciones en Partner Center.');
    if (codigo === 'sin_credenciales') throw new Error('Revisa la cuenta de pedidos y las credenciales de CUTGC Publicaciones.');
    throw new Error('La conexión cambió o la autorización venció. Pulsa «Comprobar autorización» para revisar las cuentas.');
  }
  if (r.status === 400) throw new Error('Comprueba que los datos correspondan a la app CUTGC Publicaciones.');
  if (!r.ok) throw new Error('No pudimos comprobar la conexión de publicaciones. Vuelve a intentarlo.');
  return r.json();
}

export async function cargarConexionPublicaciones(): Promise<{ scope: string; estado: EstadoPublicaciones }> {
  const revision = await pedir('/api/cloud/revision');
  if (!objeto(revision) || typeof revision.cache_scope !== 'string' || !/^[a-f0-9]{64}$/.test(revision.cache_scope)) {
    throw new Error('Entra como propietario y conecta tu cuenta de pedidos para configurar las publicaciones.');
  }
  const estado = await pedir(RUTA, revision.cache_scope);
  if (!objeto(estado) || typeof estado.configurada !== 'boolean' || typeof estado.vinculada !== 'boolean'
    || typeof estado.scope_concedido !== 'boolean' || !nombre(estado.usuario_principal) || !nombre(estado.usuario_publicacion)
    || typeof estado.redirect_uri !== 'string') throw new Error('CUTGC no pudo verificar el estado de publicaciones.');
  const p = estado.pendiente;
  let pendiente: EstadoPublicaciones['pendiente'] = null;
  if (p !== null) {
    if (!objeto(p) || typeof p.id !== 'string' || !p.id || !nombre(p.usuario_principal) || !nombre(p.usuario_publicacion)) {
      throw new Error('CUTGC no pudo verificar la autorización pendiente.');
    }
    pendiente = { id: p.id, usuario_principal: p.usuario_principal, usuario_publicacion: p.usuario_publicacion };
  }
  return { scope: revision.cache_scope, estado: {
    configurada: estado.configurada, vinculada: estado.vinculada, scope_concedido: estado.scope_concedido,
    usuario_principal: estado.usuario_principal, usuario_publicacion: estado.usuario_publicacion,
    pendiente, redirect_uri: estado.redirect_uri,
  } };
}

export async function autorizarPublicaciones(scope: string): Promise<string> {
  const datos = await pedir(RUTA + '/autorizar', scope, {});
  if (!objeto(datos) || typeof datos.url !== 'string') throw new Error('CUTGC no recibió el enlace de autorización.');
  return datos.url;
}

export function configurarPublicaciones(scope: string, app_key: string, app_secret: string): Promise<unknown> {
  return pedir(RUTA + '/configurar', scope, { app_key, app_secret });
}

export function confirmarPublicaciones(scope: string, id: string): Promise<unknown> {
  return pedir(RUTA + '/confirmar', scope, { id, confirmar: true });
}

export function desconectarPublicaciones(scope: string): Promise<unknown> {
  return pedir(RUTA + '/desconectar', scope, { confirmar: true });
}
