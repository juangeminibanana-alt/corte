/** El modo web se establece antes de montar la aplicación y sus consultas. */
import { abrirExterno, infoPlataforma } from '@/plataforma';
import { accionNativa } from './clienteNativo';
let nube = false;
let nativo = false;
let espacioActual: string | undefined;
export const espacioVerificado = (): string | undefined => espacioActual;
export function fijarEspacioVerificado(scope?: string): void { espacioActual = scope; }
export const ORIGEN_CORTE = __ORIGEN_SERVICIO__;
export function esClienteNativo(): boolean { return nativo; }
export function fijarClienteNativo(valor: boolean): void { nativo = valor; }
export function origenNube(): string { return nativo ? ORIGEN_CORTE : window.location.origin; }

export function esNube(): boolean { return nube; }
export function fijarModoNube(valor: boolean): void { nube = valor; }

export function urlAutorizacionNube(enlace: string): URL {
  const url = new URL(enlace);
  const permitida = ['tiktok.com', 'tiktokshop.com'].some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  if (url.protocol !== 'https:' || !permitida || url.username || url.password) throw new Error('TikTok devolvió una dirección de autorización no válida.');
  return url;
}

/** OAuth abre la página oficial en la misma pestaña para evitar bloqueos de ventanas emergentes. */
export function abrirAutorizacionNube(enlace: string, comprobarApertura = false): void | Promise<void> {
  const url = urlAutorizacionNube(enlace);
  if (nativo) return abrirExterno(url.href).then(abierto => {
    if (!abierto && comprobarApertura) throw new Error('No se pudo abrir el enlace oficial de TikTok en este dispositivo.');
  });
  window.location.assign(url.href);
}

export function expirarSesionNube(): void {
  if (nube) window.dispatchEvent(new Event('corte:sesion-cerrada'));
}

const PENDIENTE = 'cutgc.cierre-pendiente';
export function cierrePendiente(): boolean {
  try { return localStorage.getItem(PENDIENTE) === '1'; } catch { return false; }
}

export async function cerrarSesionNube(): Promise<void> {
  fijarEspacioVerificado();
  try { localStorage.setItem(PENDIENTE, '1'); } catch { /* Modo privado. */ }
  window.dispatchEvent(new Event('corte:cerrando'));
  try {
    if (nativo || infoPlataforma().plataforma !== 'navegador') {
      await accionNativa('logout');
    } else {
      const respuesta = await fetch('/api/cloud/logout', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'X-CH-Hub': '1', Accept: 'application/json' },
      });
      if (!respuesta.ok && respuesta.status !== 401) throw new Error('No pudimos cerrar la sesión. Inténtalo de nuevo.');
      try { const { salirFirebase } = await import('./firebase'); await salirFirebase(); } catch { /* La sesión del servidor ya se cerró. */ }
    }
    try { localStorage.removeItem(PENDIENTE); localStorage.removeItem('cutgc.espacio-verificado'); } catch { /* Modo privado. */ }
    window.history.replaceState(null, '', '/');
    window.location.reload();
  } catch (e) {
    window.dispatchEvent(new Event('corte:fallo-cierre'));
    throw e;
  }
}
