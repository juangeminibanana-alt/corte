import { Activity, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ContextoCreador, integracionesDeSesion } from './espacioCreador';
import { ContextoOrigenConexiones, origenDeConexiones } from './EnlaceConexion';
import { PortadaAcceso } from './PortadaAcceso';
import { cerrarSesionNube, fijarEspacioVerificado } from './entorno';
import css from './AccesoNube.module.css';

const ALCANCE = /^[a-f0-9]{64}$/;
const CLAVE = 'cutgc.espacio-verificado';
type Sesion = { cloud: true; authenticated: boolean; owner_scope?: string; cache_scope?: string; origen_conexiones?: unknown };

function recordarEspacio(espacio: string): void {
  // Los identificadores de novedades y filtros de las versiones anteriores no tenían dueño.
  try {
    if (localStorage.getItem(CLAVE) === espacio) return;
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of Object.keys(storage)) {
        if (key.startsWith('corte.') && key !== 'corte.tema') storage.removeItem(key);
      }
    }
    localStorage.setItem(CLAVE, espacio);
  } catch { /* Las consultas y medios privados viven en memoria. */ }
}

/** La credencial del dispositivo sólo indica que se puede consultar al servidor. */
export function CuentaVerificada({ children, contrasena = false, navegador = false }: { children: ReactNode; contrasena?: boolean; navegador?: boolean }): ReactElement {
  const [sesion, setSesion] = useState<Sesion | null>(null);
  const [fallo, setFallo] = useState(false);
  const [suspendida, setSuspendida] = useState(true);
  const [intento, setIntento] = useState(0);
  const ultima = useRef<string | null>(null);

  useEffect(() => {
    let viva = true;
    let solicitud: AbortController | null = null;
    let temporizador = 0;
    const suspender = () => { fijarEspacioVerificado(); setSuspendida(true); setFallo(false); };
    const descartar = () => { setSesion(null); suspender(); };
    const cancelar = () => { solicitud?.abort(); solicitud = null; window.clearTimeout(temporizador); };
    async function comprobar(ocultar: boolean) {
      if (ocultar) { cancelar(); suspender(); }
      if (document.hidden || solicitud) return;
      const actual = new AbortController();
      solicitud = actual;
      temporizador = window.setTimeout(() => actual.abort(), 15000);
      try {
        const r = await fetch('/api/cloud/session', { credentials: 'same-origin', cache: 'no-store', signal: actual.signal, headers: { Accept: 'application/json' } });
        if (!viva || solicitud !== actual) return;
        if (r.status === 401) { descartar(); window.location.reload(); return; }
        if (!r.ok) throw new Error('sesion');
        const d: Sesion = await r.json();
        if (!viva || solicitud !== actual) return;
        if (!d || d.cloud !== true || typeof d.authenticated !== 'boolean') throw new Error('sesion');
        if (!d.authenticated) { descartar(); window.location.reload(); return; }
        if ((!contrasena || d.owner_scope !== undefined) && (typeof d.owner_scope !== 'string' || !ALCANCE.test(d.owner_scope))) throw new Error('cuenta');
        if (d.cache_scope !== undefined && (typeof d.cache_scope !== 'string' || !ALCANCE.test(d.cache_scope))) throw new Error('cuenta');
        const espacio = [d.owner_scope ?? 'password', d.cache_scope ?? ''].join(':');
        if (ultima.current !== null && ultima.current !== espacio) {
          descartar();
          recordarEspacio(espacio);
          window.location.reload(); // Descarta también las consultas y objetos multimedia en memoria.
          return;
        }
        ultima.current = espacio;
        fijarEspacioVerificado(d.cache_scope ?? d.owner_scope);
        recordarEspacio(espacio);
        setFallo(false);
        setSesion(d); setSuspendida(false);
      } catch {
        if (viva && solicitud === actual) { fijarEspacioVerificado(); setSesion(null); setFallo(true); }
      } finally {
        if (solicitud === actual) { solicitud = null; window.clearTimeout(temporizador); }
      }
    }
    function volver() { void comprobar(true); }
    function visibilidad() {
      if (document.hidden) { cancelar(); suspender(); }
      else volver();
    }
    function conexion(evento: Event) {
      const estado = (evento as CustomEvent<{ emparejado?: boolean; revocado?: boolean }>).detail;
      if (estado?.emparejado === false || estado?.revocado === true) volver();
    }
    function sinRed() { fijarEspacioVerificado(); cancelar(); setSesion(null); setFallo(true); }
    function otraPestana(evento: StorageEvent) {
      if (evento.key === CLAVE && evento.newValue !== ultima.current) volver();
    }
    void comprobar(true);
    const reloj = window.setInterval(() => void comprobar(false), 30000);
    document.addEventListener('visibilitychange', visibilidad);
    window.addEventListener('creatorhub-reanudar', volver);
    window.addEventListener('creatorhub-conexion', conexion);
    window.addEventListener('online', volver);
    window.addEventListener('offline', sinRed);
    window.addEventListener('storage', otraPestana);
    return () => {
      viva = false; fijarEspacioVerificado(); cancelar();
      window.clearInterval(reloj);
      document.removeEventListener('visibilitychange', visibilidad);
      window.removeEventListener('creatorhub-reanudar', volver);
      window.removeEventListener('creatorhub-conexion', conexion);
      window.removeEventListener('online', volver);
      window.removeEventListener('offline', sinRed);
      window.removeEventListener('storage', otraPestana);
    };
  }, [contrasena, intento]);

  // Activity conserva el índice del carrusel y el estado de una ficha al volver del selector nativo.
  // Mientras espera al servidor oculta el DOM y desconecta los efectos del contenido privado.
  return <>
    {sesion && <Activity mode={suspendida ? 'hidden' : 'visible'}>
      <ContextoCreador.Provider value={integracionesDeSesion(sesion)}>
        <ContextoOrigenConexiones.Provider value={navegador ? origenDeConexiones(sesion.origen_conexiones, window.location.origin) : null}>
          {children}
        </ContextoOrigenConexiones.Provider>
      </ContextoCreador.Provider>
    </Activity>}
    {(!sesion || suspendida) && <PortadaAcceso><section className={css.panel} aria-live="polite">
    <h1>{fallo ? 'Comprueba tu conexión' : 'Verificando tu cuenta'}</h1>
    <p>{fallo ? 'Conéctate a internet para verificar tu acceso y abrir tu estudio.' : 'Estamos confirmando el acceso a tu espacio privado.'}</p>
    {fallo ? <><button className={css.principal} onClick={() => setIntento(i => i + 1)}>Volver a intentar</button>
      <button className={css.enlace} onClick={() => void cerrarSesionNube().catch(() => setFallo(true))}>Cerrar sesión</button></> : <span className={css.carga} aria-hidden="true" />}
  </section></PortadaAcceso>}
  </>;
}
