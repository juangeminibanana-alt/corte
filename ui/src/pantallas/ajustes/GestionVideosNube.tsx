import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import type { EstadoDisplay } from '@/contrato';
import { Boton, Chip } from '@/componentes';
import { ErrorHub } from '@/datos';
import { obtenerTransporte } from '../../datos/transporte';
import { EnlaceConexion } from '../../nube/EnlaceConexion';
import { abrirAutorizacionNube } from '../../nube/entorno';
import { Aviso, Fila, FilaLibre, Grupo } from './piezas';
import css from './ajustes.module.css';

type Permiso = { concedido: boolean; conectada: boolean; scope: string | null; usuario: string | null };

async function consultar(): Promise<Permiso> {
  const transporte = await obtenerTransporte();
  const sesion = await transporte.obtener('/api/cloud/session') as { cache_scope?: string } | null;
  const e = await transporte.obtener('/api/display/estado') as Partial<EstadoDisplay> | null;
  if (!e || typeof e.conectada !== 'boolean' || typeof e.estado !== 'string') {
    throw new Error('estado_incompleto');
  }
  return {
    concedido: e.video_manage_concedido === true,
    conectada: e.conectada && e.estado === 'conectada',
    scope: typeof sesion?.cache_scope === 'string' && /^[a-f0-9]{64}$/.test(sesion.cache_scope) ? sesion.cache_scope : null,
    usuario: e.usuario?.username || null,
  };
}

export function GestionVideosNube(): ReactElement {
  const [permiso, setPermiso] = useState<Permiso | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const operacion = useRef<symbol | null>(null);
  const comprobar = useCallback(async (): Promise<void> => {
    if (operacion.current) return;
    const turno = Symbol();
    operacion.current = turno;
    setOcupado(true); setError('');
    try {
      const resultado = await consultar();
      if (operacion.current === turno) setPermiso(resultado);
    } catch {
      if (operacion.current === turno) {
        setPermiso(null); setError('No pudimos verificar el permiso con CUTGC. Vuelve a comprobarlo.');
      }
    } finally {
      if (operacion.current === turno) { operacion.current = null; setOcupado(false); }
    }
  }, []);
  useEffect(() => {
    const alVolver = (): void => { if (document.visibilityState === 'visible') void comprobar(); };
    const alRestaurar = (e: PageTransitionEvent): void => { if (e.persisted) alVolver(); };
    void comprobar();
    window.addEventListener('focus', alVolver);
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('pageshow', alRestaurar);
    return () => {
      operacion.current = null;
      window.removeEventListener('focus', alVolver);
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('pageshow', alRestaurar);
    };
  }, [comprobar]);
  const autorizar = async (): Promise<void> => {
    if (operacion.current || !permiso?.scope || !permiso.conectada || permiso.concedido) return;
    const turno = Symbol();
    operacion.current = turno;
    setOcupado(true); setError('');
    try {
      const transporte = await obtenerTransporte();
      const respuesta = await transporte.pedir('POST', '/api/display/autorizar-gestion', { confirmar: true }, permiso.scope);
      if (!respuesta || typeof respuesta !== 'object' || !('url' in respuesta) || typeof respuesta.url !== 'string') {
        throw new Error('enlace_invalido');
      }
      if (operacion.current === turno) abrirAutorizacionNube(respuesta.url);
    } catch (e) {
      if (operacion.current === turno) setError(e instanceof ErrorHub ? e.mensaje : 'No pudimos abrir la autorización de TikTok. Comprueba el permiso e inténtalo de nuevo.');
    } finally {
      if (operacion.current === turno) { operacion.current = null; setOcupado(false); }
    }
  };
  return <Grupo titulo="Gestión de tus videos" acciones={<Boton deshabilitado={ocupado} icono="RefreshCw"
    alPulsar={() => void comprobar()}>Comprobar permiso</Boton>}>
    <Fila etiqueta={permiso?.usuario ? 'Permiso de @' + permiso.usuario.replace(/^@/, '') : 'Permiso de gestión'}
      descripcion="Es opcional. Puedes consultar tus métricas y pedidos con las conexiones actuales.">
      <Chip tono={permiso?.concedido ? 'ok' : 'neutro'}>
        {permiso ? (permiso.concedido ? 'Concedido' : 'Sin conceder') : error ? 'Sin verificar' : 'Consultando…'}
      </Chip>
    </Fila>
    <FilaLibre>
      <p className={css.parrafo}>TikTok llama <code>video.manage</code> al permiso para consultar qué puedes editar, editar y eliminar tus propias publicaciones. Para borrar un video, abre la publicación en TikTok.</p>
      <p className={css.parrafo}>Si promocionas productos de vendedores en TikTok Shop México, el video debe estar disponible para todos. Para tus otros videos, puedes elegir quién los ve en los ajustes de privacidad de la publicación en TikTok.</p>
      {error && <Aviso tono="critico" vivo>{error}</Aviso>}
      {permiso && !permiso.concedido && (permiso.conectada && permiso.scope
        ? <div className={css.acciones}><EnlaceConexion destino="metricas" nombre="la gestión de videos">
          <Boton variante="secundario" iconoFinal="ExternalLink" deshabilitado={ocupado} alPulsar={() => void autorizar()}>Autorizar gestión en TikTok</Boton>
        </EnlaceConexion></div>
        : <p className={css.filaDesc}>{permiso.conectada ? 'Entra como propietario de CUTGC para solicitar este permiso.' : 'Conecta primero las métricas de tu cuenta de TikTok.'}</p>)}
    </FilaLibre>
  </Grupo>;
}
