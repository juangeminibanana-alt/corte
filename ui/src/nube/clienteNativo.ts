import { fetchCorte } from './servicio';

export interface SesionNativa {
  native_client: true;
  platform: 'windows' | 'android';
  authenticated: boolean;
  connected: boolean;
  offline: boolean;
  hay_copia: boolean;
  error?: string;
  connecting?: boolean;
  browser_login?: boolean;
  browser_pending?: boolean;
  user_code?: string;
  migration_pending?: boolean;
  migration_available?: boolean;
  migration_counts?: Record<string, number>;
  migration_warning?: string;
  legacy_pending_count?: number;
}

export async function leerSesionNativa(signal?: AbortSignal): Promise<SesionNativa | null> {
  const r = await fetch('/api/native/session', { cache: 'no-store', ...(signal ? { signal } : {}), headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('No pudimos comprobar el acceso de este dispositivo.');
  const s: unknown = await r.json();
  if (s && typeof s === 'object' && 'native_client' in s && s.native_client === false && 'local_only' in s && s.local_only === true) return null;
  if (!s || typeof s !== 'object' || !('native_client' in s) || s.native_client !== true || !('authenticated' in s) || typeof s.authenticated !== 'boolean' || !('platform' in s) || !['windows', 'android'].includes(String(s.platform))) throw new Error('La aplicación no confirmó el acceso de este dispositivo.');
  return s as SesionNativa;
}

async function pedirAccionNativa(accion: 'connect' | 'logout' | 'migrate' | 'sales_notifications', datos: unknown): Promise<Response> {
  const r = await fetchCorte(`/api/native/${accion}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CH-Hub': '1' }, body: JSON.stringify(datos) });
  if (!r.ok) {
    const d: unknown = await r.json().catch(() => null);
    const mensaje = d && typeof d === 'object' && 'error' in d && d.error && typeof d.error === 'object' && 'mensaje' in d.error && typeof d.error.mensaje === 'string' ? d.error.mensaje : 'No pudimos completar el cambio. Vuelve a intentarlo.';
    throw new Error(mensaje);
  }
  return r;
}

export async function accionNativa(accion: 'connect' | 'logout' | 'migrate', datos: unknown = {}): Promise<void> {
  await pedirAccionNativa(accion, datos);
}

export interface RevisionPendientes {
  scope: string;
  cuenta: string;
  total: number;
  items: Array<{ id: string; tipo: string; texto: string }>;
}

export async function revisarCambiosAnteriores(destino?: { scope: string; id: string }): Promise<RevisionPendientes> {
  const r = await pedirAccionNativa('migrate', destino
    ? { review_pending: true, confirm: true, scope: destino.scope, pending_ids: [destino.id] }
    : { review_pending: true });
  const d = await r.json() as RevisionPendientes;
  if (!d || typeof d.scope !== 'string' || !/^[a-f0-9]{64}$/.test(d.scope) || typeof d.cuenta !== 'string'
      || !Number.isInteger(d.total) || !Array.isArray(d.items)
      || d.items.some(x => !x || typeof x.id !== 'string' || typeof x.tipo !== 'string' || typeof x.texto !== 'string')) {
    throw new Error('No pudimos leer los cambios guardados.');
  }
  return d;
}

export interface EstadoAvisosVentas {
  supported: boolean;
  enabled: boolean;
  permission: string;
}

export async function avisosVentasNativos(enabled?: boolean): Promise<EstadoAvisosVentas> {
  const r = await pedirAccionNativa('sales_notifications', enabled === undefined ? {} : { enabled });
  const d: unknown = await r.json();
  if (!d || typeof d !== 'object' || !('supported' in d) || typeof d.supported !== 'boolean' ||
    !('enabled' in d) || typeof d.enabled !== 'boolean' || !('permission' in d) || typeof d.permission !== 'string') {
    throw new Error('El dispositivo no confirmó el estado de los avisos de venta.');
  }
  return { supported: d.supported, enabled: d.enabled, permission: d.permission };
}
