import { useEffect, useRef, useState } from 'react';
import type { UserCredential } from 'firebase/auth';
import { clienteFirebase, errorGoogle, type ConfigFirebase } from './firebase';
import { PortadaAcceso } from './PortadaAcceso';
import css from './AccesoNube.module.css';

const CLAVE = 'cutgc.acceso-windows.v1';
const BASE64URL_32 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
type Intento = { port: number; state: string; challenge: string; hasta: number };

function vigente(d: Intento | null): d is Intento {
  return !!d && Number.isInteger(d.port) && d.port >= 1024 && d.port <= 65535 &&
    typeof d.state === 'string' && BASE64URL_32.test(d.state) &&
    typeof d.challenge === 'string' && BASE64URL_32.test(d.challenge) &&
    Number.isFinite(d.hasta) && d.hasta > Date.now() && d.hasta <= Date.now() + 300_000;
}

export function leerIntentoWindows(): { intento: Intento; nuevo: boolean } | null {
  if (window.location.hash) {
    const p = new URLSearchParams(window.location.hash.slice(1));
    const intento = { port: Number(p.get('port')), state: p.get('state') ?? '', challenge: p.get('challenge') ?? '', hasta: Date.now() + 300_000 };
    window.history.replaceState(null, '', window.location.pathname);
    sessionStorage.removeItem(CLAVE);
    if (!vigente(intento)) return null;
    sessionStorage.setItem(CLAVE, JSON.stringify(intento));
    return { intento, nuevo: true };
  }
  try {
    const intento = JSON.parse(sessionStorage.getItem(CLAVE) || 'null') as Intento | null;
    if (vigente(intento)) return { intento, nuevo: false };
  } catch { /* Un estado antiguo o dañado se descarta antes de abrir Google. */ }
  sessionStorage.removeItem(CLAVE);
  return null;
}

export function retornoWindows(intento: Intento, codigo?: string): string {
  if (!vigente(intento) || (codigo !== undefined && !BASE64URL_32.test(codigo))) throw new Error('Acceso vencido');
  const url = new URL('http://127.0.0.1:' + intento.port + '/cutgc/google/retorno');
  url.searchParams.set('state', intento.state);
  if (codigo) url.searchParams.set('code', codigo); else url.searchParams.set('error', 'cancelled');
  return url.href;
}

async function prepararGoogle() {
  const r = await fetch('/api/cloud/config', { cache: 'no-store', redirect: 'error' });
  if (!r.ok) throw new Error('Configuración de Google no disponible');
  const d = await r.json() as { auth_provider: string; firebase: ConfigFirebase };
  if (d.auth_provider !== 'firebase' || !d.firebase?.apiKey) throw new Error('Acceso no disponible');
  // La autenticación temporal de esta ventana nunca reemplaza la sesión de la web del creador.
  const { auth, sdk } = await clienteFirebase(d.firebase, 'cutgc-ingreso-windows');
  await sdk.setPersistence(auth, sdk.browserSessionPersistence);
  const proveedor = new sdk.GoogleAuthProvider();
  proveedor.setCustomParameters({ prompt: 'select_account' });
  return { auth, sdk, proveedor };
}

export function AccesoGoogleWindows() {
  const [texto, setTexto] = useState('Abriendo el selector de cuentas…');
  const [reintentar, setReintentar] = useState(false);
  const intento = useRef<Intento | null>(null);
  const google = useRef<Awaited<ReturnType<typeof prepararGoogle>> | null>(null);
  const ocupado = useRef(false);

  async function completar(resultado: UserCredential, entrada: Intento) {
    if (!vigente(entrada) || resultado.providerId !== 'google.com') throw new Error('El acceso venció.');
    setTexto('Abriendo CUTGC…');
    const token = await resultado.user.getIdToken();
    const r = await fetch('/api/native/auth/windows/code', { method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-CH-Hub': '1' },
      body: JSON.stringify({ id_token: token, state: entrada.state, code_challenge: entrada.challenge }) });
    if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'Esta cuenta de Google no tiene acceso a CUTGC.' : 'No se pudo completar el acceso. Inténtalo otra vez.');
    const codigo: unknown = (await r.json()).code;
    if (typeof codigo !== 'string' || !BASE64URL_32.test(codigo)) throw new Error('CUTGC no pudo confirmar el acceso.');
    const destino = retornoWindows(entrada, codigo);
    sessionStorage.removeItem(CLAVE);
    const g = google.current;
    if (g) await g.sdk.signOut(g.auth).catch(() => undefined);
    window.location.replace(destino);
  }

  function fallo(e: unknown) {
    setTexto(e && typeof e === 'object' && 'code' in e ? errorGoogle(e).mensaje :
      e instanceof Error && e.message.includes('cuenta de Google no tiene acceso') ? e.message : 'No pudimos completar el acceso con Google.');
    setReintentar(vigente(intento.current) && !!google.current);
  }

  useEffect(() => {
    let actual = true;
    void (async () => {
      const entrada = leerIntentoWindows();
      if (!entrada) { setTexto('Abre CUTGC en Windows y toca «Continuar con Google».'); return; }
      intento.current = entrada.intento;
      const g = await prepararGoogle();
      if (!actual) return;
      google.current = g;
      if (entrada.nuevo) {
        await g.sdk.signInWithRedirect(g.auth, g.proveedor);
        return;
      }
      const resultado = await g.sdk.getRedirectResult(g.auth);
      if (!actual) return;
      if (resultado) await completar(resultado, entrada.intento);
      else {
        // Algunos perfiles de Edge aíslan el almacenamiento del dominio de Firebase.
        setTexto('Selecciona tu cuenta para entrar a CUTGC.');
        setReintentar(true);
      }
    })().catch(e => { if (actual) fallo(e); });
    return () => { actual = false; };
  }, []);

  async function elegir() {
    const g = google.current, entrada = intento.current;
    if (!g || ocupado.current || !entrada) return;
    if (!vigente(entrada)) { setReintentar(false); setTexto('El acceso venció. Vuelve a abrir Google desde CUTGC.'); return; }
    ocupado.current = true; setReintentar(false);
    try {
      // Mantener la activación de este clic hasta abrir el selector oficial.
      const resultado = await g.sdk.signInWithPopup(g.auth, g.proveedor);
      await completar(resultado, entrada);
    } catch (e) { fallo(e); }
    finally { ocupado.current = false; }
  }

  function cancelar() {
    const entrada = intento.current;
    sessionStorage.removeItem(CLAVE);
    if (vigente(entrada)) window.location.replace(retornoWindows(entrada));
  }

  return <PortadaAcceso><section className={css.panel}>
    <h1>Continuar con Google</h1>
    <p role="status">{texto}</p>
    {reintentar && <button className={css.principal} type="button" onClick={() => void elegir()}>Elegir cuenta de Google</button>}
    {reintentar && <button className={css.enlace} type="button" onClick={cancelar}>Cancelar</button>}
  </section></PortadaAcceso>;
}
