import { useEffect, useRef, useState, type FormEvent } from 'react';
import { EnlaceRuta } from '@/app';
import { Boton, Chip, Modal } from '@/componentes';
import { EnlaceConexion } from '../../nube/EnlaceConexion';
import { abrirAutorizacionNube } from '../../nube/entorno';
import { Fila, FilaLibre, Grupo, Seccion } from '../ajustes/piezas';
import { EstadoCuenta } from './EstadoCuenta';
import {
  autorizar, configurar, desconectar, elegirTienda, listarTiendas, mensajeError, NOMBRES, PROVEEDORES,
  type Canal, type Conexion, type Estado, type Proveedor, type Tienda,
} from './servicio';
import css from './comunidad.module.css';

function FormularioClaves({ proveedor, conexion, ocupado, guardar }: {
  proveedor: Proveedor; conexion: Conexion; ocupado: boolean;
  guardar: (datos: { app_key: string; app_secret: string; authorization_url: string }) => Promise<void>;
}) {
  const business = proveedor === 'business';
  const enviar = (evento: FormEvent<HTMLFormElement>) => {
    evento.preventDefault();
    if (ocupado) return;
    const form = evento.currentTarget;
    const valores = new FormData(form);
    const campo = (nombre: string) => String(valores.get(nombre) ?? '').trim();
    const claves = { app_key: campo('app_key'), app_secret: campo('app_secret'), authorization_url: campo('authorization_url') };
    void guardar(claves);
  };
  return <form onSubmit={enviar} autoComplete="off">
    <fieldset className={css.campos} disabled={ocupado}>
      <p>Registra esta URL de regreso en el portal de {PROVEEDORES[proveedor]}.</p>
      <code className={css.url}>{conexion.redirect_uri}</code>
      <label>{business ? 'Client ID de TikTok for Business' : 'App key de la aplicación de vendedor'}<input required name="app_key" autoCapitalize="none" spellCheck={false} /></label>
      <label>App secret<input required name="app_secret" type="password" autoComplete="new-password" /></label>
      <label>{business ? 'URL de autorización del titular de la cuenta' : 'URL de autorización del vendedor'}
        <input required name="authorization_url" type="url" placeholder="https://" autoCapitalize="none" spellCheck={false} /></label>
      <div><Boton tipo="submit" variante="primario" deshabilitado={ocupado}>Guardar configuración</Boton></div>
    </fieldset>
  </form>;
}

function SelectorTienda({ scope, ocupado, elegir }: { scope: string; ocupado: boolean; elegir: (id: string) => void }) {
  const [tiendas, setTiendas] = useState<Tienda[]>([]);
  const [id, setId] = useState('');
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    setCargando(true); setError('');
    void listarTiendas(scope, control.signal).then(items => {
      if (!control.signal.aborted) { setTiendas(items); setId(''); }
    }).catch(e => { if (!control.signal.aborted) setError(mensajeError(e)); })
      .finally(() => { if (!control.signal.aborted) setCargando(false); });
    return () => control.abort();
  }, [scope, revision]);
  if (error) return <div><p role="alert">{error}</p><Boton alPulsar={() => setRevision(n => n + 1)}>Volver a consultar tiendas</Boton></div>;
  if (cargando) return <p role="status">Consultando las tiendas autorizadas…</p>;
  if (!tiendas.length) return <p>TikTok Shop aún no ha devuelto tiendas para esta autorización.</p>;
  return <div className={css.campos}>
    <label>Tienda para el chat<select value={id} onChange={e => setId(e.target.value)} disabled={ocupado}>
      <option value="">Elige una tienda</option>{tiendas.map(t => <option key={t.id} value={t.id}>{t.nombre}{t.region ? ' · ' + t.region : ''}</option>)}
    </select></label>
    <div><Boton deshabilitado={!id || ocupado} alPulsar={() => elegir(id)}>Usar esta tienda</Boton></div>
  </div>;
}

function ProveedorComunidad({ proveedor, estado, scope, comprobar }: {
  proveedor: Proveedor; estado: Estado; scope: string; comprobar: () => void;
}) {
  const [editar, setEditar] = useState(false);
  const [confirmar, setConfirmar] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  const pendiente = useRef<AbortController | null>(null);
  const conexion = estado.proveedores[proveedor];
  const canales: Canal[] = proveedor === 'business' ? ['comentarios', 'directos'] : ['compradores'];
  useEffect(() => () => { pendiente.current?.abort(); }, []);
  const ejecutar = async (tarea: (signal: AbortSignal) => Promise<void>) => {
    if (pendiente.current) return;
    const control = new AbortController();
    pendiente.current = control; setOcupado(true); setError('');
    try { await tarea(control.signal); }
    catch (e) { if (!control.signal.aborted) setError(mensajeError(e)); }
    finally { if (!control.signal.aborted) { pendiente.current = null; setOcupado(false); } }
  };
  return <Grupo titulo={PROVEEDORES[proveedor]}>
    {canales.map(canal => {
      const acceso = estado.canales[canal];
      const lectura = acceso.conectado && acceso.leer;
      const respuesta = acceso.conectado && acceso.responder;
      return <Fila key={canal} etiqueta={NOMBRES[canal]}>
        <Chip tono={lectura ? 'ok' : 'neutro'}>{lectura ? 'Lectura autorizada' : 'Lectura pendiente'}</Chip>{' '}
        <Chip tono={respuesta ? 'ok' : 'neutro'}>{respuesta ? 'Respuesta autorizada' : 'Respuesta pendiente'}</Chip>
      </Fila>;
    })}
    <FilaLibre><div className={css.pila}>
      {conexion.configurado && <div><EnlaceConexion destino="comunidad" nombre={PROVEEDORES[proveedor]}><Boton variante="secundario" iconoFinal="ExternalLink" deshabilitado={ocupado}
        alPulsar={() => void ejecutar(async signal => {
          const url = await autorizar(scope, proveedor, signal);
          if (!signal.aborted) await abrirAutorizacionNube(url, true);
        })}>{conexion.conectado ? 'Reautorizar en ' : 'Conectar con '}{PROVEEDORES[proveedor]}</Boton></EnlaceConexion></div>}
      {!conexion.configurado && <p>{conexion.puede_configurar ? 'Configura la aplicación para iniciar la autorización.' : 'El administrador de CUTGC debe configurar esta integración.'}</p>}
      {conexion.conectado && <div><Boton variante="fantasma" deshabilitado={ocupado} alPulsar={() => setConfirmar(true)}>Desconectar {PROVEEDORES[proveedor]}</Boton></div>}
      {conexion.puede_configurar && !conexion.conectado && <div><Boton variante="fantasma" deshabilitado={ocupado}
        alPulsar={() => setEditar(!editar)}>{editar ? 'Cerrar configuración' : 'Configurar aplicación'}</Boton></div>}
      {editar && !conexion.conectado && conexion.puede_configurar && <FormularioClaves {...{ proveedor, conexion, ocupado }} guardar={datos =>
        ejecutar(async signal => { await configurar(scope, proveedor, datos, signal); if (!signal.aborted) comprobar(); })} />}
      {proveedor === 'shop' && conexion.requiere_tienda && <SelectorTienda {...{ scope, ocupado }}
        elegir={id => void ejecutar(async signal => { await elegirTienda(scope, id, signal); if (!signal.aborted) comprobar(); })} />}
      {error && <p role="alert">{error}</p>}
      <Modal abierto={confirmar} titulo={'¿Desconectar ' + PROVEEDORES[proveedor] + '?'} alCerrar={() => setConfirmar(false)}
        pie={<><Boton deshabilitado={ocupado} alPulsar={() => setConfirmar(false)}>Cancelar</Boton>
          <Boton variante="peligro" deshabilitado={ocupado} alPulsar={() => void ejecutar(async signal => {
            setConfirmar(false); await desconectar(scope, proveedor, signal); if (!signal.aborted) comprobar();
          })}>Desconectar de CUTGC</Boton></>}>
        <p>La bandeja dejará de recibir los comentarios o mensajes de esta conexión hasta que vuelvas a autorizarla.</p>
      </Modal>
    </div></FilaLibre>
  </Grupo>;
}

export function AjustesComunidad() {
  return <Seccion id="comunidad" titulo="Permisos de comunidad">
    <EstadoCuenta conservarAlVolver>{(scope, estado, comprobar) => <div className={css.pila}>
      <div className={css.cabecera}><EnlaceRuta a="/comunidad">Abrir bandeja de comunidad</EnlaceRuta>
        <Boton icono="RefreshCw" alPulsar={comprobar}>Comprobar permisos</Boton></div>
      <ProveedorComunidad proveedor="business" {...{ scope, estado, comprobar }} />
      <ProveedorComunidad proveedor="shop" {...{ scope, estado, comprobar }} />
    </div>}</EstadoCuenta>
  </Seccion>;
}
