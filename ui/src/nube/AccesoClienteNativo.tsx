import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { accionNativa, leerSesionNativa, type SesionNativa } from './clienteNativo';
import { alVolverAlFrente } from '@/plataforma';
import { MarcaGoogle } from './MarcaGoogle';
import { PortadaAcceso } from './PortadaAcceso';
import css from './AccesoNube.module.css';
import nativo from './AccesoClienteNativo.module.css';
import { CuentaVerificada } from './CuentaVerificada';

export function AccesoClienteNativo(p: { inicial: SesionNativa; children: ReactNode }): ReactElement {
  const [sesion, setSesion] = useState(p.inicial);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  const mutacionActiva = useRef(false);
  const generacion = useRef(0);
  useEffect(() => {
    let vivo = true;
    let activo = false;
    const actualizar = async (): Promise<void> => {
      if (activo || mutacionActiva.current) return;
      const inicio = generacion.current;
      activo = true;
      try {
        const s = await leerSesionNativa();
        if (vivo && s && inicio === generacion.current) {
          setSesion(s);
          if (sesion.authenticated && !s.authenticated) window.location.reload();
        }
      } catch {
        // Un fallo de lectura no revoca una credencial. CuentaVerificada exige y revalida el dueño del espacio.
      }
      finally { activo = false; }
    };
    void actualizar();
    const alVolver = (): void => { if (!document.hidden) void actualizar(); };
    const t = window.setInterval(() => void actualizar(), sesion.authenticated && !sesion.migration_pending ? 30_000 : 2500);
    const quitarReanudacion = alVolverAlFrente(() => void actualizar());
    window.addEventListener('focus', alVolver);
    window.addEventListener('creatorhub-conexion', alVolver);
    return () => {
      vivo = false;
      window.clearInterval(t);
      quitarReanudacion();
      window.removeEventListener('focus', alVolver);
      window.removeEventListener('creatorhub-conexion', alVolver);
    };
  }, [sesion.authenticated, sesion.migration_pending]);

  const actuar = async (accion: 'connect' | 'migrate', datos?: unknown): Promise<void> => {
    if (mutacionActiva.current) return;
    mutacionActiva.current = true;
    generacion.current += 1;
    setOcupado(true);
    setError('');
    let fallo = '';
    try {
      await accionNativa(accion, datos);
    } catch (e) {
      fallo = e instanceof Error ? e.message : 'No pudimos completar la conexión.';
    }
    // Si el navegador no se abre, el dispositivo puede conservar una solicitud que ya creó.
    try {
      const actual = await leerSesionNativa();
      if (actual) setSesion(actual);
    } catch {
      if (!fallo) fallo = 'No pudimos comprobar la sesión del dispositivo. Vuelve a intentarlo.';
    } finally {
      mutacionActiva.current = false;
      setOcupado(false);
      setError(fallo);
    }
  };
  if (sesion.authenticated && !sesion.migration_pending) return <CuentaVerificada>{p.children}</CuentaVerificada>;
  const migrar = sesion.authenticated && sesion.migration_pending;
  const seleccionando = ocupado || sesion.connecting === true;
  const android = sesion.platform === 'android';
  const navegador = android && sesion.browser_login === true;
  const pendiente = navegador && sesion.browser_pending === true;
  const titulo = migrar ? 'Recupera tu organización' : pendiente ? 'Aprueba este dispositivo' : 'Tu estudio de creación';
  const pantalla = <PortadaAcceso principal={!migrar && !pendiente}>
      <section className={css.panel} aria-labelledby="acceso-nativo" aria-busy={ocupado}>
      <h1 id="acceso-nativo" className={migrar || pendiente ? undefined : css.tituloEstudio}>{titulo}</h1>
      {migrar ? <>
        <p>Hay información guardada de tu aplicación anterior. Puedes incorporar tus planes, notas y recordatorios a este espacio.</p>
        {sesion.migration_counts ? <dl className={nativo.conteos}>{Object.entries(sesion.migration_counts).filter(([, n]) => n > 0).map(([k, n]) => <div key={k}><dt>{k.replaceAll('_', ' ')}</dt><dd>{n}</dd></div>)}</dl> : null}
        {sesion.migration_warning ? <p className={nativo.aviso}>{sesion.migration_warning}</p> : null}
        <button className={css.principal} disabled={ocupado} onClick={() => void actuar('migrate', { confirm: true })}>{ocupado ? 'Guardando…' : 'Recuperar organización anterior'}</button>
        <button className={css.enlace} disabled={ocupado} onClick={() => void actuar('migrate', { confirm: false })}>Conservarla para después</button>
      </> : navegador ? <AccesoPorNavegador sesion={sesion} ocupado={ocupado} conectar={datos => void actuar('connect', datos)} /> : <>
        <p>Inicia sesión para abrir tus videos, prendas y pedidos en tu espacio privado.</p>
        <button type="button" className={css.google} disabled={ocupado || (android && seleccionando)} onClick={() => void actuar('connect', !android && sesion.connecting ? { reabrir: true } : undefined)}>
          <MarcaGoogle />
          {seleccionando ? (android || ocupado ? 'Eligiendo cuenta…' : 'Volver a abrir Google') : 'Continuar con Google'}
        </button>
        <p className={css.notaGoogle}>Tú eliges qué cuenta de TikTok conectar y revisas sus permisos en TikTok.</p>
        {sesion.connecting && <p className={css.notaGoogle} role="status">Elige tu cuenta en {android ? 'el selector de Android' : 'la ventana de Google en Microsoft Edge'}.</p>}
      </>}
      {error || sesion.error ? <p role="alert" className={css.error}>{sesion.error || error}</p> : null}
    </section>
  </PortadaAcceso>;
  return migrar ? <CuentaVerificada>{pantalla}</CuentaVerificada> : pantalla;
}

function AccesoPorNavegador({ sesion, ocupado, conectar }: {
  sesion: SesionNativa;
  ocupado: boolean;
  conectar: (datos?: { reabrir: true } | { cancelar: true }) => void;
}): ReactElement {
  const pendiente = sesion.browser_pending === true;
  const iniciando = sesion.connecting === true && !pendiente;
  const codigo = pendiente && typeof sesion.user_code === 'string' && /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(sesion.user_code)
    ? sesion.user_code : null;
  return <>
    {pendiente ? <>
      <p role="status">Esperando tu aprobación en el sitio oficial de CUTGC.</p>
      {codigo && <dl className={nativo.codigo}><dt>Código de este dispositivo</dt><dd>{codigo}</dd></dl>}
      <p className={css.notaGoogle}>{codigo ? 'Comprueba que el código coincida antes de aprobar. Vuelve a CUTGC con Atrás o desde tus aplicaciones recientes.' : 'Cuando apruebes el dispositivo, vuelve a CUTGC con Atrás o desde tus aplicaciones recientes.'}</p>
    </> : <p>Entra con Google en el sitio oficial de CUTGC y aprueba este dispositivo. Después, vuelve con Atrás o desde tus aplicaciones recientes.</p>}
    <button type="button" className={css.google} disabled={ocupado || iniciando}
      onClick={() => conectar(pendiente ? { reabrir: true } : undefined)}>
      <MarcaGoogle />
      {pendiente ? 'Volver a abrir el navegador' : ocupado || iniciando ? 'Abriendo el navegador…' : 'Continuar con Google en el navegador'}
    </button>
    {iniciando && <p role="status" className={css.notaGoogle}>Preparando la solicitud de este dispositivo…</p>}
    {(pendiente || iniciando) && <button type="button" className={css.enlace} disabled={ocupado}
      onClick={() => conectar({ cancelar: true })}>Cancelar solicitud</button>}
    {!pendiente && <p className={css.notaGoogle}>Tú eliges qué cuenta de TikTok conectar y revisas sus permisos en TikTok.</p>}
  </>;
}
