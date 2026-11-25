import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Boton, CampoTexto, Chip, Modal } from '@/componentes';
import { abrirAutorizacionNube } from '../../nube/entorno';
import { Aviso, Dato, Fila, FilaLibre, Grupo } from './piezas';
import {
  autorizarPublicaciones, cargarConexionPublicaciones, configurarPublicaciones,
  confirmarPublicaciones, desconectarPublicaciones,
} from './publicacionesConexion';
import css from './ajustes.module.css';

function usuario(nombre: string | null): string {
  return nombre ? '@' + nombre.replace(/^@+/, '') : 'Sin identificar';
}

function mensaje(e: unknown): string {
  return e instanceof Error && !(e instanceof TypeError) && !(e instanceof DOMException)
    ? e.message : 'No pudimos contactar con CUTGC. Comprueba tu conexión y vuelve a intentarlo.';
}

function Credenciales(p: {
  redirect: string; ocupado: boolean; guardar: (clave: string, secreto: string) => void;
}): ReactElement {
  const [clave, setClave] = useState('');
  const secreto = useRef('');
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const limpiar = (): void => {
    secreto.current = '';
    setClave('');
    setVersion((n) => n + 1);
  };
  useEffect(() => {
    window.addEventListener('pagehide', limpiar);
    return () => { window.removeEventListener('pagehide', limpiar); secreto.current = ''; };
  }, []);
  const guardar = (e: FormEvent): void => {
    e.preventDefault();
    if (p.ocupado) return;
    if (!clave.trim() || !secreto.current.trim()) {
      setError('Pega la App key y el App secret de CUTGC Publicaciones.');
      return;
    }
    setError('');
    p.guardar(clave.trim(), secreto.current.trim());
    limpiar();
  };
  return <form className={css.pila} autoComplete="off" onSubmit={guardar} aria-label="Credenciales de CUTGC Publicaciones">
    <p className={css.parrafo}>En Partner Center, abre CUTGC Publicaciones y copia sus credenciales de aplicación.</p>
    <CampoTexto etiqueta="App key de publicaciones" valor={clave} alCambiar={setClave} monoespaciado />
    <CampoTexto key={version} etiqueta="App secret de publicaciones" tipo="password" valor="" alCambiar={(v) => { secreto.current = v; }} />
    <p className={css.redirect}>URL de regreso de esta app <code>{p.redirect}</code></p>
    {error && <Aviso tono="critico" vivo>{error}</Aviso>}
    <div className={css.acciones}><Boton tipo="submit" variante="primario" deshabilitado={p.ocupado}>Guardar credenciales de publicaciones</Boton></div>
  </form>;
}

/** El servidor resuelve el callback. Al regresar se consulta su estado antes de permitir la confirmación. */
export function PublicacionesNube({ administrada = false }: { administrada?: boolean } = {}): ReactElement {
  const [conexion, setConexion] = useState<Awaited<ReturnType<typeof cargarConexionPublicaciones>> | null>(null);
  const [comprobando, setComprobando] = useState(false);
  const [aviso, setAviso] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  const [editar, setEditar] = useState(false);
  const [desconectar, setDesconectar] = useState(false);
  const bloqueo = useRef(false);
  const lectura = useRef<symbol | null>(null);
  const montado = useRef(false);
  const comprobar = useCallback(async (manual = false): Promise<void> => {
    if (!montado.current || bloqueo.current || lectura.current) return;
    const turno = Symbol();
    lectura.current = turno;
    setComprobando(true);
    try {
      const datos = await cargarConexionPublicaciones();
      if (lectura.current !== turno) return;
      setConexion(datos); setError('');
      setAviso(manual && datos.estado.configurada && !datos.estado.pendiente && !datos.estado.vinculada
        ? 'TikTok todavía no ha enviado la autorización. Termina los pasos en tu teléfono y vuelve a comprobar.' : '');
    } catch (e) {
      if (lectura.current === turno) { setError(mensaje(e)); setAviso(''); }
    } finally {
      if (lectura.current === turno) { lectura.current = null; setComprobando(false); }
    }
  }, []);
  useEffect(() => {
    montado.current = true;
    void comprobar();
    const visible = (): void => { if (document.visibilityState === 'visible') void comprobar(); };
    const regreso = (e: PageTransitionEvent): void => { if (e.persisted) void comprobar(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    window.addEventListener('pageshow', regreso);
    return () => {
      montado.current = false; lectura.current = null;
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', visible);
      window.removeEventListener('pageshow', regreso);
    };
  }, [comprobar]);
  const ejecutar = async (accion: (scope: string) => Promise<unknown>, vuelve = true): Promise<void> => {
    if (!conexion || bloqueo.current) return;
    bloqueo.current = true;
    // Una lectura iniciada antes de confirmar puede devolver el estado anterior.
    lectura.current = null;
    setComprobando(false); setOcupado(true); setError(''); setAviso('');
    try {
      await accion(conexion.scope);
      if (vuelve && montado.current) {
        setEditar(false); setDesconectar(false); setConexion(null);
        bloqueo.current = false;
        void comprobar();
      }
    } catch (e) {
      setDesconectar(false); setError(mensaje(e));
    } finally {
      bloqueo.current = false; setOcupado(false);
    }
  };
  const abrir = (): void => { void ejecutar(async (scope) => {
    abrirAutorizacionNube(await autorizarPublicaciones(scope));
  }, false); };
  const estado = conexion?.estado;
  const pendiente = estado?.pendiente;
  const permiso = !!estado?.scope_concedido;
  return <Grupo titulo="CUTGC Publicaciones" acciones={(estado?.configurada || error) &&
    <Boton cargando={comprobando} deshabilitado={ocupado} icono="RefreshCw" alPulsar={() => void comprobar(true)}>Comprobar autorización</Boton>}>
    {error && <FilaLibre><Aviso tono="critico" vivo>{error}</Aviso></FilaLibre>}
    {aviso && <FilaLibre><Aviso tono="info" vivo>{aviso}</Aviso></FilaLibre>}
    {!estado && !error && <p className={css.vacioGrupo} role="status">Consultando la cuenta de publicaciones…</p>}
    {estado && <>
      <Fila etiqueta="Videos con productos" descripcion="Autoriza la cuenta que publicará los videos de TikTok Shop. Tus pedidos siguen vinculados a la cuenta principal.">
        <Chip tono={pendiente ? 'atencion' : estado.vinculada && permiso ? 'ok' : 'neutro'}>
          {pendiente ? 'Por confirmar' : estado.vinculada ? (permiso ? 'Lista para publicar' : 'Falta permiso') : 'Sin vincular'}
        </Chip>
      </Fila>
      <Dato etiqueta="Cuenta de pedidos" valor={usuario(pendiente ? pendiente.usuario_principal : estado.usuario_principal)} />
      {(pendiente || estado.vinculada) && <Dato etiqueta={pendiente ? 'Cuenta que vas a vincular' : 'Cuenta de publicaciones'} valor={usuario(pendiente ? pendiente.usuario_publicacion : estado.usuario_publicacion)} />}
      {pendiente ? <FilaLibre>
        <p className={css.parrafo}>Revisa ambas cuentas antes de confirmar qué perfil publicará tus videos.</p>
        <div className={css.acciones}>
          <Boton variante="primario" deshabilitado={ocupado || !pendiente.usuario_principal || !pendiente.usuario_publicacion}
            alPulsar={() => void ejecutar((scope) => confirmarPublicaciones(scope, pendiente.id))}>Confirmar cuenta de publicaciones</Boton>
          <Boton deshabilitado={ocupado} alPulsar={abrir}>Autorizar otra cuenta</Boton>
        </div>
      </FilaLibre> : <>
        {estado.vinculada && <Dato etiqueta="Permiso para publicar videos con productos" valor={permiso ? 'Concedido' : 'Pendiente en TikTok Shop'} />}
        {estado.configurada && !editar && <FilaLibre>
          {!estado.vinculada && <p className={css.parrafo}>Al iniciar, tienes 10 minutos para completar la autorización en TikTok. Después vuelve aquí para confirmarla.</p>}
          <div className={css.acciones}>
          <Boton variante={estado.vinculada && permiso ? 'secundario' : 'primario'} deshabilitado={ocupado} alPulsar={abrir}>
            {estado.vinculada ? 'Volver a autorizar publicaciones' : 'Autorizar CUTGC Publicaciones'}
          </Boton>
          {estado.vinculada ? <Boton variante="peligro" deshabilitado={ocupado} alPulsar={() => setDesconectar(true)}>Desconectar publicaciones</Boton>
            : !administrada && <Boton deshabilitado={ocupado} alPulsar={() => setEditar(true)}>Cambiar credenciales de publicaciones</Boton>}
        </div></FilaLibre>}
        {administrada && !estado.configurada && <FilaLibre>En espera de TikTok</FilaLibre>}
        {!administrada && (!estado.configurada || editar) && <FilaLibre>
          <Credenciales key={conexion?.scope} redirect={estado.redirect_uri} ocupado={ocupado}
            guardar={(clave, secreto) => void ejecutar((scope) => configurarPublicaciones(scope, clave, secreto))} />
          {editar && <div className={css.acciones}><Boton variante="fantasma" deshabilitado={ocupado} alPulsar={() => setEditar(false)}>Cancelar</Boton></div>}
        </FilaLibre>}
      </>}
      <Modal abierto={desconectar} titulo="¿Desconectar publicaciones?" alCerrar={() => setDesconectar(false)}
        pie={<><Boton deshabilitado={ocupado} alPulsar={() => setDesconectar(false)}>Cancelar</Boton>
          <Boton variante="peligro" cargando={ocupado} alPulsar={() => void ejecutar(desconectarPublicaciones)}>Confirmar desconexión</Boton></>}>
        <p>Se retirará la conexión de publicaciones de {usuario(estado.usuario_publicacion)}. La cuenta de pedidos seguirá conectada.</p>
      </Modal>
    </>}
  </Grupo>;
}
