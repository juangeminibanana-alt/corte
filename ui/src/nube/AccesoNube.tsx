import { useEffect, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { infoPlataforma } from '@/plataforma';
import { MarcaGoogle } from './MarcaGoogle';
import { PortadaAcceso } from './PortadaAcceso';
import { cerrarSesionNube, cierrePendiente, fijarClienteNativo, fijarModoNube } from './entorno';
import { leerSesionNativa, type SesionNativa } from './clienteNativo';
import { AccesoClienteNativo } from './AccesoClienteNativo';
import { clienteFirebase, errorGoogle, type ConfigFirebase } from './firebase';
import { CuentaVerificada } from './CuentaVerificada';
import css from './AccesoNube.module.css';

type Acceso = 'comprobando' | 'local' | 'autorizado' | 'entrar' | 'error';
type ConfigAcceso = { auth_provider: 'firebase'; firebase: ConfigFirebase } | { auth_provider: 'password' };

function configAcceso(v: unknown): ConfigAcceso | null {
  if (v === null || typeof v !== 'object' || !('auth_provider' in v)) return null;
  if (v.auth_provider === 'password') return { auth_provider: 'password' };
  if (v.auth_provider !== 'firebase' || !('firebase' in v) || v.firebase === null || typeof v.firebase !== 'object') return null;
  const f = v.firebase;
  if (!('apiKey' in f) || typeof f.apiKey !== 'string' || !f.apiKey || !('authDomain' in f) || typeof f.authDomain !== 'string' || !f.authDomain || !('projectId' in f) || typeof f.projectId !== 'string' || !f.projectId || !('appId' in f) || typeof f.appId !== 'string' || !f.appId) return null;
  return { auth_provider: 'firebase', firebase: { apiKey: f.apiKey, authDomain: f.authDomain, projectId: f.projectId, appId: f.appId, ...('storageBucket' in f && typeof f.storageBucket === 'string' ? { storageBucket: f.storageBucket } : {}) } };
}

/** El acceso al servidor se verifica antes de solicitar cualquier dato de la cuenta. */
export function AccesoNube(p: { children: ReactNode }): ReactElement {
  const [acceso, setAcceso] = useState<Acceso>('comprobando');
  const [intento, setIntento] = useState(0);
  const [clave, setClave] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [config, setConfig] = useState<ConfigAcceso | null>(null);
  const [puedeRedirigir, setPuedeRedirigir] = useState(false);
  const [nativa, setNativa] = useState<SesionNativa | null>(null);
  const [cerrando, setCerrando] = useState(cierrePendiente);
  const [falloCierre, setFalloCierre] = useState(cierrePendiente);

  useEffect(() => {
    if (cerrando) return;
    if (import.meta.env.DEV && import.meta.env.VITE_DEMO === '1') {
      setAcceso('local');
      return undefined;
    }
    let vivo = true;
    const c = new AbortController();
    const tiempo = window.setTimeout(() => c.abort(), 15000);
    void (async () => {
      try {
        if (infoPlataforma().plataforma !== 'navegador') {
          const s = await leerSesionNativa(c.signal);
          if (s) {
            fijarClienteNativo(true); fijarModoNube(true);
            if (vivo) setNativa(s);
            return;
          }
          fijarModoNube(false);
          if (vivo) setAcceso('local');
          return;
        }
        const r = await fetch('/api/cloud/session', { credentials: 'same-origin', cache: 'no-store', signal: c.signal, headers: { Accept: 'application/json' } });
        if (r.status === 404 && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
            && await leerSesionNativa(c.signal) === null) {
          if (vivo) setAcceso('local');
          return;
        }
        if (!r.ok) throw new Error('sesion');
        const datos: unknown = await r.json();
        if (datos === null || typeof datos !== 'object' || !('cloud' in datos) || datos.cloud !== true || !('authenticated' in datos) || typeof datos.authenticated !== 'boolean') throw new Error('sesion');
        fijarModoNube(true);
        if (datos.authenticated) {
          if (!('owner_scope' in datos)) {
            // Sólo la instalación histórica con contraseña carece de dueño Firebase.
            const conf = await fetch('/api/cloud/config', { credentials: 'same-origin', cache: 'no-store', signal: c.signal });
            const configuracion = conf.ok ? configAcceso(await conf.json()) : null;
            if (configuracion?.auth_provider !== 'password') throw new Error('sesion');
            if (vivo) setConfig(configuracion);
          }
          if (vivo) setAcceso('autorizado');
          return;
        }
        const conf = await fetch('/api/cloud/config', { credentials: 'same-origin', cache: 'no-store', signal: c.signal });
        if (!conf.ok) throw new Error('config');
        const configuracion = configAcceso(await conf.json());
        if (!configuracion) throw new Error('config');
        if (vivo) { setConfig(configuracion); setAcceso('entrar'); }
        if (configuracion.auth_provider === 'firebase') {
          try {
            const { auth, sdk } = await clienteFirebase(configuracion.firebase);
            const regreso = await sdk.getRedirectResult(auth);
            if (regreso && vivo) {
              setEnviando(true);
              try { await verificarGoogle(await regreso.user.getIdToken(true)); if (vivo) revisarSesion(); }
              catch (e) { if (vivo) setError(e instanceof Error ? e.message : 'No pudimos verificar tu acceso.'); }
              finally { if (vivo) setEnviando(false); }
            }
          } catch (e) { if (vivo) setError(errorGoogle(e).mensaje); }
        }
      } catch (e) {
        if (vivo) {
          if (e instanceof Error && e.message === 'config') setError('Falta completar la configuración del acceso en el servidor.');
          else setError('El servidor no respondió. Revisa tu conexión y vuelve a intentarlo.');
          setAcceso('error');
        }
      } finally { window.clearTimeout(tiempo); }
    })();
    return () => { vivo = false; window.clearTimeout(tiempo); c.abort(); };
  }, [intento, cerrando]);

  useEffect(() => {
    const cerrandoAhora = (): void => { setCerrando(true); setFalloCierre(false); };
    const falloAlCerrar = (): void => setFalloCierre(true);
    const expirada = (): void => {
      setNativa(null); setAcceso('comprobando');
      window.location.reload();
    };
    const otraVentana = (e: StorageEvent): void => {
      if (e.key !== 'cutgc.cierre-pendiente') return;
      if (e.newValue === '1') { cerrandoAhora(); setFalloCierre(true); }
      else expirada();
    };
    window.addEventListener('storage', otraVentana);
    window.addEventListener('corte:sesion-cerrada', expirada);
    window.addEventListener('corte:cerrando', cerrandoAhora);
    window.addEventListener('corte:fallo-cierre', falloAlCerrar);
    return () => {
      window.removeEventListener('storage', otraVentana);
      window.removeEventListener('corte:sesion-cerrada', expirada);
      window.removeEventListener('corte:cerrando', cerrandoAhora);
      window.removeEventListener('corte:fallo-cierre', falloAlCerrar);
    };
  }, []);

  const revisarSesion = (): void => { setAcceso('comprobando'); setIntento(i => i + 1); };

  const verificarGoogle = async (idToken: string): Promise<void> => {
    const r = await fetch('/api/cloud/login', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CH-Hub': '1' },
      body: JSON.stringify({ id_token: idToken }),
    });
    if (!r.ok) throw new Error(r.status === 403 ? 'Esta cuenta de Google no tiene acceso a este espacio de CUTGC.' : r.status === 429 ? 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' : 'No pudimos verificar tu acceso. Vuelve a entrar con Google.');
    const datos: unknown = await r.json();
    if (datos === null || typeof datos !== 'object' || !('authenticated' in datos) || datos.authenticated !== true) throw new Error('El servidor no confirmó el acceso. Inténtalo de nuevo.');
  };

  const entrarGoogle = async (redirigir = false): Promise<void> => {
    if (!config || config.auth_provider !== 'firebase' || enviando) return;
    setEnviando(true); setError(''); setPuedeRedirigir(false);
    try {
      const { auth, sdk } = await clienteFirebase(config.firebase);
      const provider = new sdk.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      if (redirigir) { await sdk.signInWithRedirect(auth, provider); return; }
      const resultado = await sdk.signInWithPopup(auth, provider);
      try { await verificarGoogle(await resultado.user.getIdToken(true)); revisarSesion(); }
      catch (e) { await sdk.signOut(auth); setError(e instanceof Error ? e.message : 'No pudimos verificar tu acceso.'); }
    } catch (e) { const detalle = errorGoogle(e); setError(detalle.mensaje); setPuedeRedirigir(detalle.redirigir); }
    finally { setEnviando(false); }
  };

  const entrar = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (enviando) return;
    if (!clave) { setError('Escribe tu contraseña para continuar.'); return; }
    setEnviando(true);
    setError('');
    try {
      const r = await fetch('/api/cloud/login', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CH-Hub': '1' },
        body: JSON.stringify({ password: clave }),
      });
      if (!r.ok) {
        setError(r.status === 429 ? 'Demasiados intentos. Espera unos minutos antes de volver a entrar.' : r.status === 401 ? 'La contraseña no es correcta. Inténtalo de nuevo.' : 'No pudimos iniciar sesión. Inténtalo de nuevo.');
        return;
      }
      const datos: unknown = await r.json();
      if (datos === null || typeof datos !== 'object' || !('authenticated' in datos) || datos.authenticated !== true) throw new Error('sesion');
      setClave('');
      revisarSesion();
    } catch { setError('No pudimos conectar con CUTGC. Revisa tu conexión e inténtalo de nuevo.'); }
    finally { setEnviando(false); }
  };

  if (cerrando) return <PortadaAcceso><section className={css.panel}>
    <h1>{falloCierre ? 'Completa el cierre de sesión' : 'Cerrando sesión'}</h1>
    <p role="status">{falloCierre ? 'Tu estudio está bloqueado. Vuelve a intentarlo para terminar de cerrar la sesión.' : 'Estamos cerrando el acceso a este dispositivo.'}</p>
    {falloCierre && <button className={css.principal} onClick={() => void cerrarSesionNube().catch(() => setFalloCierre(true))}>Reintentar cierre</button>}
  </section></PortadaAcceso>;
  if (nativa) return <AccesoClienteNativo inicial={nativa}>{p.children}</AccesoClienteNativo>;
  if (acceso === 'local') return <>{p.children}</>;
  if (acceso === 'autorizado') return <CuentaVerificada navegador contrasena={config?.auth_provider === 'password'}>{p.children}</CuentaVerificada>;
  return (
    <PortadaAcceso principal={acceso === 'entrar'} mostrarVisor={acceso === 'entrar' || acceso === 'error'}>
      <section className={css.panel} aria-labelledby="acceso-titulo" aria-busy={acceso === 'comprobando' || enviando}>
        {acceso === 'comprobando' ? <><h1 id="acceso-titulo">Abriendo tu espacio</h1><p role="status">Comprobando el acceso a CUTGC…</p><span className={css.carga} aria-hidden="true" /></> : acceso === 'error' ? <><h1 id="acceso-titulo">No pudimos conectar</h1><p role="alert">{error || 'El servidor no respondió. Revisa tu conexión y vuelve a intentarlo.'}</p><button className={css.principal} onClick={() => { setError(''); setAcceso('comprobando'); setIntento((i) => i + 1); }}>Volver a intentar</button></> : <>
          <h1 className={css.tituloEstudio} id="acceso-titulo">Tu estudio de creación</h1>
          <p>Inicia sesión para abrir tus videos, prendas y pedidos en tu espacio privado.</p>
          {config?.auth_provider === 'firebase' ? <div className={css.formulario}>
            <button className={css.google} type="button" onClick={() => void entrarGoogle()} disabled={enviando}>
              <MarcaGoogle />
              {enviando ? 'Verificando acceso…' : 'Continuar con Google'}
            </button>
            <p className={css.notaGoogle}>Tú eliges qué cuenta de TikTok conectar y revisas sus permisos en TikTok.</p>
            {puedeRedirigir ? <button className={css.enlace} onClick={() => void entrarGoogle(true)} disabled={enviando}>Continuar en esta pestaña</button> : null}
            {error ? <p className={css.error} role="alert">{error}</p> : null}
          </div> : <form onSubmit={(e) => void entrar(e)} className={css.formulario}>
            <label htmlFor="clave-acceso">Contraseña de acceso</label>
            <input id="clave-acceso" name="password" type="password" autoComplete="current-password" value={clave} onChange={(e) => setClave(e.target.value)} autoFocus required aria-invalid={error ? true : undefined} aria-describedby={error ? 'error-acceso' : undefined} disabled={enviando} />
            {error ? <p id="error-acceso" className={css.error} role="alert">{error}</p> : null}
            <button className={css.principal} type="submit" disabled={enviando}>{enviando ? 'Entrando…' : 'Entrar a CUTGC'}<span aria-hidden="true">→</span></button>
          </form>}
        </>}
      </section>
    </PortadaAcceso>
  );
}
