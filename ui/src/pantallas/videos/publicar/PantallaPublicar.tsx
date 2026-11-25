import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Pantalla, useRuta } from '@/app';
import { Boton, EncabezadoPantalla, Modal } from '@/componentes';
import { useConsulta } from '@/datos';
import { identificadorArchivo } from '../../../plataforma/archivoVideo';
import { todosLosProductos, vistaDetalle } from '../../productos/logica';
import { Agenda, EstadoVideo, mensajeError } from './Agenda';
import { envioDeCuenta } from './envio';
import { aceptaVideo, obtenerCuenta, pedir, validarArchivo } from './servicio';
import { VideoLocal } from '../../../reproductor/VideoLocal';
import css from './publicar.module.css';

type Cuenta = Awaited<ReturnType<typeof obtenerCuenta>>;
type Prenda = { product_id: string; nombre: string };
const sugerir = (titulo: string) => Array.from(titulo.replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim()).slice(0, 29).join('').trim();

interface GuionAprobado { planId: string; descripcion: string }

function Formulario({ cuenta, productoInicial, guion, actualizarAgenda }: { cuenta: Cuenta; productoInicial: string; guion?: GuionAprobado; actualizarAgenda: () => void }) {
  const productos = useConsulta('productos', {});
  const muestras = useConsulta('muestras', { recibidas: true });
  const ficha = useConsulta('producto', { id: productoInicial }, { activa: !!productoInicial });
  const opciones = useMemo(() => {
    const lista: Prenda[] = todosLosProductos(productos.datos?.items ?? [], muestras.datos?.items ?? []);
    if (ficha.datos && !lista.some(p => p.product_id === ficha.datos!.product_id)) lista.push({ product_id: ficha.datos.product_id, nombre: vistaDetalle(ficha.datos).nombre });
    return lista.filter(p => /^\d{1,25}$/.test(p.product_id));
  }, [productos.datos, muestras.datos, ficha.datos]);
  const [id, elegir] = useState(productoInicial);
  const producto = opciones.find(p => p.product_id === id);
  const [etiqueta, setEtiqueta] = useState<string | null>(null);
  const ancla = etiqueta ?? sugerir(producto?.nombre ?? '');
  const [archivo, setArchivo] = useState<{ file: File; seleccion: string | null } | null>(null);
  const envio = envioDeCuenta(cuenta.scope, !!productoInicial || !!guion);
  const estado = useSyncExternalStore(envio.suscribir, envio.leer, envio.leer);
  useEffect(() => () => envio.cancelarCarga(), [envio]);
  const [descripcion, setDescripcion] = useState(guion?.descripcion ?? '');
  const [ia, setIa] = useState(false);
  const [programar, setProgramar] = useState(false);
  const [fecha, setFecha] = useState('');
  const [confirmar, setConfirmar] = useState(false);
  const ocupado = estado.fase === 'cargando' || estado.fase === 'enviando';
  const [error, setError] = useState('');
  const [nuevo, setNuevo] = useState(0);
  function preparar() {
    setError('');
    if (!producto || !archivo) { setError('Elige un producto y un archivo de video.'); return; }
    if (!/^[\p{L}\p{N} ]+$/u.test(ancla.trim()) || Array.from(ancla.trim()).length > 29) { setError('La etiqueta debe tener de 1 a 29 letras, números o espacios.'); return; }
    if (programar && !(new Date(fecha).getTime() > Date.now())) { setError('Elige una fecha y hora futuras.'); return; }
    setConfirmar(true);
  }
  async function enviar() {
    if (!cuenta.permitida || !archivo || !producto || !confirmar || estado.fase !== 'edicion') return;
    setConfirmar(false); setError('');
    await envio.enviar({
      archivo: archivo.file, seleccion: archivo.seleccion, producto: producto.product_id, etiqueta: ancla.trim(),
      descripcion, ia, ...(guion ? { planId: guion.planId } : {}),
      ...(programar ? { programadaAt: Math.floor(new Date(fecha).getTime() / 1000) } : {}),
    });
    actualizarAgenda();
  }
  function reiniciar() {
    envio.terminar();
    elegir(productoInicial); setEtiqueta(null); setArchivo(null); setDescripcion(guion?.descripcion ?? ''); setIa(false);
    setProgramar(false); setFecha(''); setError(''); setNuevo(n => n + 1);
  }
  if (estado.fase === 'aceptada' || estado.fase === 'programada' || estado.fase === 'revisar') return <section className={css.form}>
    <p role="status">{estado.fase === 'aceptada' ? 'TikTok Shop aceptó el envío.' : estado.fase === 'programada'
      ? 'El video quedó programado.' : 'Comprueba la agenda y tus videos en TikTok antes de repetir el envío.'}</p>
    {estado.fase === 'revisar' && estado.error && <p role="alert">{estado.error}</p>}
    {estado.fase === 'aceptada' && estado.videoId && <EstadoVideo id={estado.videoId} scope={cuenta.scope} />}
    {estado.fase === 'revisar' && estado.puedeReintentar &&
      <Boton alPulsar={() => { void envio.reintentar().then(actualizarAgenda); }}>Reintentar con el mismo archivo cargado</Boton>}
    <Boton alPulsar={reiniciar}>{estado.fase === 'revisar' ? 'Ya revisé el resultado' : 'Preparar otro video'}</Boton>
    {guion && <a href="#/ia">Volver al Estudio IA</a>}
  </section>;
  const fallo = error || (estado.fase === 'edicion' ? estado.error : '');
  return <>
    <form className={css.form} onSubmit={e => { e.preventDefault(); preparar(); }}>
      <fieldset disabled={ocupado}>
        <label>Producto<select disabled={!!guion} value={id} onChange={e => { elegir(e.target.value); setEtiqueta(null); }}>
          <option value="">Elige una prenda</option>{opciones.map(p => <option key={p.product_id} value={p.product_id}>{p.nombre}</option>)}
        </select></label>
        {(productos.error || muestras.error || ficha.error) && <div className={css.acciones}><span>Algunos productos no pudieron cargarse.</span><Boton alPulsar={() => { void productos.refrescar(); void muestras.refrescar(); if (productoInicial) void ficha.refrescar(); }}>Reintentar</Boton></div>}
        <label>Etiqueta del enlace<input value={ancla} onChange={e => setEtiqueta(e.target.value)} placeholder="Nombre que aparecerá en TikTok Shop" /></label>
        <label>Archivo de video
          <span className={css.selectorArchivo}>
            <span aria-hidden="true">{archivo ? 'Cambiar video' : 'Seleccionar video'}</span>
            <input aria-label="Archivo de video" key={nuevo} type="file" accept={aceptaVideo} onChange={e => {
              const el = e.currentTarget, file = el.files?.[0]; setError(''); envio.cambiarArchivo(); setArchivo(null);
              if (!file) return;
              try {
                const problema = validarArchivo(file); if (problema) throw new Error(problema);
                setArchivo({ file, seleccion: identificadorArchivo(file) });
              } catch (err) { el.value = ''; setError(mensajeError(err)); }
            }} />
          </span>
          {archivo && <span className={css.nombreArchivo} aria-hidden="true">{archivo.file.name}</span>}
        </label>
        {archivo && <VideoLocal className={css.previa} archivo={archivo.file} pausar={confirmar || ocupado} />}
        <label>Descripción<textarea rows={3} maxLength={4000} value={descripcion} onChange={e => setDescripcion(e.target.value)} /></label>
        <label className={css.casilla}><input type="checkbox" checked={ia} onChange={e => setIa(e.target.checked)} />Contenido generado con IA</label>
        <label className={css.casilla}><input type="checkbox" checked={programar} onChange={e => setProgramar(e.target.checked)} />Programar para después</label>
        {programar && <label>Fecha y hora de este dispositivo<input type="datetime-local" value={fecha} onChange={e => setFecha(e.target.value)} /></label>}
      </fieldset>
      {fallo && <p role="alert">{fallo}</p>}
      {estado.fase === 'cargando' && <div className={css.acciones}><p role="status">Subiendo video · {Math.round(estado.progreso * 100)} %</p>
        <Boton alPulsar={() => envio.cancelarCarga()}>Cancelar carga</Boton></div>}
      {estado.fase === 'enviando' && <p role="status">{estado.programar ? 'Guardando en la agenda…' : 'Enviando a TikTok Shop…'}</p>}
      <div><Boton tipo="submit" variante="primario" deshabilitado={!cuenta.permitida || ocupado}>{programar ? 'Revisar programación' : 'Revisar publicación'}</Boton></div>
    </form>
    <Modal abierto={confirmar} titulo={programar ? '¿Programar este video?' : '¿Publicar este video ahora?'} alCerrar={() => setConfirmar(false)}
      pie={<><Boton alPulsar={() => setConfirmar(false)}>Volver a editar</Boton><Boton variante="primario" alPulsar={() => void enviar()}>{programar ? 'Confirmar programación' : 'Confirmar publicación'}</Boton></>}>
      <p>{archivo?.file.name}</p><p>{producto?.nombre}</p><p>Etiqueta · {ancla}</p>{descripcion && <p>{descripcion}</p>}
      {ia && <p>Marcado como contenido generado con IA.</p>}
      <p>{programar ? 'CUTGC enviará el video el ' + new Date(fecha).toLocaleString('es-MX') + ', incluso con la app cerrada.' : 'CUTGC enviará el video a tu cuenta de TikTok Shop con el enlace a este producto.'}</p>
    </Modal>
  </>;
}

function DesdePlan({ cuenta, producto, planId, actualizarAgenda }: { cuenta: Cuenta; producto: string; planId: string; actualizarAgenda: () => void }) {
  const [guion, setGuion] = useState<GuionAprobado | null>(null);
  const [error, setError] = useState('');
  const [intento, reintentar] = useState(0);
  useEffect(() => {
    let activo = true;
    setError('');
    async function cargar() {
      if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(planId) || !/^\d{1,25}$/.test(producto)) throw new Error('Abre el guion desde su plan en Estudio IA.');
      const plan = await pedir('/api/ia/planes/' + planId, cuenta.scope);
      const propuesta = Array.isArray(plan.propuestas) ? plan.propuestas.find(p => p?.producto_id === producto) : undefined;
      if (plan.id !== planId || plan.estado !== 'aprobado' || typeof propuesta?.guion?.descripcion !== 'string') throw new Error('Aprueba esta prenda en su plan antes de preparar la publicación.');
      if (activo) setGuion({ planId, descripcion: propuesta.guion.descripcion });
    }
    void cargar().catch(e => { if (activo) setError(mensajeError(e)); });
    return () => { activo = false; };
  }, [cuenta.scope, producto, planId, intento]);
  if (error) return <section><p role="alert">{error}</p><Boton alPulsar={() => reintentar(x => x + 1)}>Reintentar</Boton> <a href="#/ia">Volver al Estudio IA</a></section>;
  if (!guion) return <p role="status">Cargando el guion aprobado…</p>;
  return <Formulario cuenta={cuenta} productoInicial={producto} guion={guion} actualizarAgenda={actualizarAgenda} />;
}

export function PantallaPublicar() {
  const { consulta } = useRuta();
  const inicial = consulta.get('producto') ?? '';
  const planId = consulta.get('plan');
  const [cuenta, setCuenta] = useState<Cuenta | null>(null);
  const [error, setError] = useState('');
  const [intento, setIntento] = useState(0), [agenda, setAgenda] = useState(0);
  useEffect(() => {
    let actual = true; setError('');
    void obtenerCuenta().then(c => { if (actual) setCuenta(c); }).catch(e => { if (actual) { setCuenta(null); setError(mensajeError(e)); } });
    return () => { actual = false; };
  }, [intento]);
  return <Pantalla titulo="Publicar video" lista={!!cuenta || !!error} className={css.pagina!}>
    <EncabezadoPantalla titulo="Publicar video" volver={{ a: '/videos', etiqueta: 'Volver a Videos' }} />
    {!cuenta && !error && <p role="status">Comprobando la cuenta de publicaciones…</p>}
    {(error || cuenta && !cuenta.permitida) && <section className={css.aviso}><p role="status">{error || 'Tu cuenta necesita permiso de TikTok Shop para publicar.'}</p>
      <div className={css.acciones}><a href="#/ajustes/tiktok">Abrir conexión y ajustes</a><Boton alPulsar={() => setIntento(n => n + 1)}>Comprobar autorización</Boton></div></section>}
    {cuenta && <>{planId !== null
      ? <DesdePlan key={cuenta.scope + planId + inicial} cuenta={cuenta} producto={inicial} planId={planId} actualizarAgenda={() => setAgenda(n => n + 1)} />
      : <Formulario key={cuenta.scope + inicial} cuenta={cuenta} productoInicial={/^\d{1,25}$/.test(inicial) ? inicial : ''} actualizarAgenda={() => setAgenda(n => n + 1)} />}
      <Agenda key={'agenda-' + cuenta.scope} scope={cuenta.scope} version={agenda} /></>}
  </Pantalla>;
}
