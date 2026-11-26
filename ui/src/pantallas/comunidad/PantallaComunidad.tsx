import { useEffect, useRef, useState } from 'react';
import { EnlaceRuta, Pantalla } from '@/app';
import { AreaTexto, Boton, Chip, EncabezadoPantalla, Icono, Segmentado } from '@/componentes';
import { EstadoCuenta } from './EstadoCuenta';
import { FotoComentario } from './FotoComentario';
import { formatosFoto, prepararFoto, type FotoRespuesta } from './fotoRespuesta';
import { mensajeError, NOMBRES, responder, responderConFoto, rutaHilos, type Canal, type Estado, type Item } from './servicio';
import { usePagina } from './usePagina';
import css from './comunidad.module.css';

const opciones = [
  { valor: 'comentarios', etiqueta: 'Comentarios' }, { valor: 'directos', etiqueta: 'Directos' },
  { valor: 'compradores', etiqueta: 'Compradores' },
] as const;

const fechaCorta = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
function fecha(item: Item): string {
  if (typeof item.fecha !== 'number' || !Number.isFinite(item.fecha) || item.fecha <= 0) return '';
  const instante = new Date(item.fecha * 1000);
  return Number.isNaN(instante.getTime()) ? '' : fechaCorta.format(instante);
}

function contenido(item: Item): string {
  if (item.texto) return item.texto;
  if (item.tipo === 'IMAGE') return 'Imagen compartida';
  if (item.tipo === 'VIDEO' || item.tipo === 'SHARE_POST') return 'Video compartido';
  return 'Consulta el contenido de este mensaje en TikTok.';
}

function Mensaje({ item, comentario = false }: { item: Item; comentario?: boolean }) {
  const autor = item.propio ? 'Tu cuenta' : item.titulo || 'Usuario de TikTok';
  const foto = comentario && typeof item.imagen_url === 'string' &&
    /^\/api\/comunidad\/imagenes\/[\w.~-]+$/.test(item.imagen_url) && item.imagen_url;
  return <><div className={css.metaMensaje}><strong>{autor}</strong>
    {fecha(item) && <small>{fecha(item)}</small>}</div>{(item.texto || !foto) && <p>{comentario && item.tipo === 'IMAGE' && !item.texto
      ? 'Imagen del comentario no disponible.' : contenido(item)}</p>}
    {foto && <FotoComentario url={foto} autor={autor} />}</>;
}

type Orden = 'recientes' | 'antiguos' | 'comentarios';
function ordenar(items: Item[], orden: Orden) {
  return [...items].sort((a, b) => {
    if (orden === 'comentarios' && a.comentarios !== b.comentarios) return (b.comentarios ?? 0) - (a.comentarios ?? 0);
    if (!a.fecha || !b.fecha) return Number(Boolean(b.fecha)) - Number(Boolean(a.fecha));
    return orden === 'antiguos' ? a.fecha - b.fecha : b.fecha - a.fecha;
  });
}

function Portada({ item, video }: { item: Item; video: boolean }) {
  const url = item.portada_url;
  const [fallida, fallo] = useState<string | null>(null);
  return <span className={video ? css.portada : css.avatar} aria-hidden="true">
    {video && typeof url === 'string' && (url.startsWith('/api/comunidad/videos/') || url.startsWith('/img/v/')) && fallida !== url
      ? <img src={url} alt="" loading="lazy" onError={() => fallo(url)} />
      : <Icono nombre={video ? 'Clapperboard' : 'MessageCircle'} tamano={20} />}
  </span>;
}

type Lista = ReturnType<typeof usePagina>;
const hora = new Intl.DateTimeFormat('es-MX', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
function Actualizacion({ lista }: { lista: Lista }) {
  return <small className={css.actualizacion}>{lista.actualizada && <>Actualizado {hora.format(lista.actualizada)} · </>}
    {lista.reintento ? 'Próxima consulta a partir de ' + hora.format(lista.reintento) : 'Cada ' + lista.segundos + ' s'}</small>;
}
function PieLista({ lista, vacio }: { lista: Lista; vacio: string }) {
  return <>
    {lista.error ? <div><p role="alert">{lista.error}</p>{!lista.reintento && <Boton alPulsar={() => void lista.cargar()}>Volver a consultar</Boton>}</div>
      : lista.ocupada && !lista.actualizada ? <p role="status">Cargando…</p>
      : lista.items.length === 0 ? <p>{vacio}</p> : null}
    {lista.cursor && !lista.error ? <Boton deshabilitado={lista.ocupada} alPulsar={() => void lista.cargar(true)}>Cargar más</Boton> : null}
  </>;
}

function Respuestas({ scope, ruta, comentario, activa }: { scope: string; ruta: string; comentario: string; activa: boolean }) {
  const lista = usePagina(scope, ruta + '?' + new URLSearchParams({ comentario_id: comentario }), activa, 15);
  return <div className={css.cita}>
    <ul className={css.lista} aria-label="Respuestas al comentario">{ordenar(lista.items, 'antiguos').map(item => <li className={css.mensaje} key={item.id}>
      <Mensaje item={item} comentario />
    </li>)}</ul>
    <PieLista lista={lista} vacio="Este comentario todavía no tiene respuestas." />
    {lista.reintento && <Actualizacion lista={lista} />}
  </div>;
}

interface Borrador { destino: Item | null; textos: Record<string, string>; fotos: Record<string, FotoRespuesta> }
function Conversacion({ scope, canal, hilo, permiteRespuesta, permiteFoto, volver, activa, enfocar, borradores }: {
  scope: string; canal: Canal; hilo: Item; permiteRespuesta: boolean; permiteFoto: boolean; volver: () => void; activa: boolean;
  enfocar: boolean; borradores: Map<string, Borrador>;
}) {
  const ruta = rutaHilos(canal, hilo.id);
  const lista = usePagina(scope, ruta, activa, 15);
  const [borrador, setBorrador] = useState<Borrador>(() => borradores.get(hilo.id) ?? { destino: null, textos: {}, fotos: {} });
  const destino = borrador.destino;
  const clave = destino?.id ?? '';
  const texto = borrador.textos[clave] ?? '';
  const foto = borrador.fotos[clave];
  const guardar = (nuevo: Borrador) => { borradores.set(hilo.id, nuevo); setBorrador(nuevo); };
  const setTexto = (valor: string) => guardar({ ...borrador, textos: { ...borrador.textos, [clave]: valor } });
  const [abierto, setAbierto] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [enviando, setEnviando] = useState(false);
  const [preparando, setPreparando] = useState(false);
  const [aviso, setAviso] = useState('');
  const [error, setError] = useState('');
  const pendiente = useRef<AbortController | null>(null);
  const preparacion = useRef<AbortController | null>(null);
  const selector = useRef<HTMLInputElement>(null);
  const comentario = canal === 'comentarios';
  const titulo = useRef<HTMLHeadingElement>(null);
  const puedeEnviar = permiteRespuesta && (!comentario || Boolean(destino && lista.items.some(item =>
    item.id === destino.id && item.puede_responder !== false)));
  useEffect(() => { if (enfocar) titulo.current?.focus({ preventScroll: true }); }, [enfocar, hilo.id]);
  useEffect(() => () => { pendiente.current?.abort(); preparacion.current?.abort(); }, []);
  const seleccionar = async (archivo: File) => {
    if (preparacion.current || pendiente.current || !destino || !permiteFoto || !puedeEnviar) return;
    const control = new AbortController();
    preparacion.current = control;
    setPreparando(true); setError(''); setAviso('');
    try {
      const nueva = await prepararFoto(archivo, control.signal);
      if (!control.signal.aborted) guardar({ ...borrador, fotos: { ...borrador.fotos, [clave]: nueva } });
    } catch (e) {
      if (!control.signal.aborted) setError(mensajeError(e));
    } finally {
      if (!control.signal.aborted) { preparacion.current = null; setPreparando(false); }
    }
  };
  const fotosRestantes = () => {
    const otras = { ...borrador.fotos };
    delete otras[clave];
    return otras;
  };
  const enviar = async () => {
    const contenido = texto.trim();
    if (pendiente.current || preparacion.current || !puedeEnviar || (foto ? !permiteFoto || !destino : !contenido)) return;
    const control = new AbortController();
    pendiente.current = control;
    setEnviando(true); setError(''); setAviso('');
    try {
      if (foto && destino) await responderConFoto(scope, ruta, destino.id, foto, control.signal);
      else await responder(scope, ruta, contenido, destino?.id ?? null, control.signal);
      if (control.signal.aborted) return;
      guardar({ destino: null, textos: foto ? borrador.textos : { ...borrador.textos, [clave]: '' }, fotos: fotosRestantes() });
      setAviso(foto ? 'Foto publicada.' : comentario ? 'Respuesta publicada.' : 'Mensaje enviado.');
      if (comentario && destino) { setAbierto(destino.id); setRevision(n => n + 1); }
      await lista.cargar(false, true);
    } catch (e) {
      if (!control.signal.aborted) setError(mensajeError(e) + ' Revisa la conversación antes de volver a enviar.');
    } finally {
      if (!control.signal.aborted) { pendiente.current = null; setEnviando(false); }
    }
  };
  return <section className={css.detalle} aria-label={comentario ? 'Comentarios del video' : 'Conversación'}>
    <div className={css.cabecera}>
      <Boton variante="fantasma" icono="ArrowLeft" alPulsar={volver}>{comentario ? 'Ver videos' : 'Ver conversaciones'}</Boton>
      <Boton icono="RefreshCw" deshabilitado={lista.ocupada || enviando || !!lista.reintento} alPulsar={() => void lista.cargar()}>Actualizar</Boton>
    </div>
    <header className={css.identidad}><Portada item={hilo} video={comentario} /><div><h2 ref={titulo} tabIndex={-1}>{hilo.titulo}</h2>
      {fecha(hilo) && <small>{fecha(hilo)}</small>}</div></header>
    <div className={css.cabecera}><h3>{comentario ? 'Comentarios del video' : 'Mensajes'}</h3><Actualizacion lista={lista} /></div>
    <ul className={comentario ? css.lista : css.chat}>{ordenar(lista.items, comentario ? 'recientes' : 'antiguos').map(item => <li key={item.id}
      className={comentario ? css.mensaje : css.burbuja} data-propio={item.propio || undefined}>
      <Mensaje item={item} comentario={comentario} />
      {comentario && ((item.respuestas ?? 0) > 0 || abierto === item.id) && <button type="button" className={css.enlace} aria-expanded={abierto === item.id}
        onClick={() => setAbierto(abierto === item.id ? null : item.id)}>{abierto === item.id ? 'Ocultar respuestas' : 'Ver respuestas (' + item.respuestas + ')'}</button>}
      {abierto === item.id && <Respuestas key={revision} {...{ scope, ruta, activa }} comentario={item.id} />}
      {comentario && permiteRespuesta && item.puede_responder !== false && <button className={css.enlace} type="button" disabled={enviando || preparando}
        aria-pressed={destino?.id === item.id} onClick={() => { guardar({ ...borrador, destino: item }); setAviso(''); setError(''); }}>
        {destino?.id === item.id ? 'Comentario seleccionado' : 'Responder a este comentario'}
      </button>}
    </li>)}</ul>
    <PieLista lista={lista} vacio={comentario ? 'Este video todavía no tiene comentarios.' : 'Esta conversación todavía no tiene mensajes.'} />
    {aviso && <p role="status">{aviso}</p>}
    {error && <p role="alert">{error}</p>}
    {!permiteRespuesta ? <p>Solo lectura. <EnlaceRuta a="/ajustes/comunidad">Revisar permisos de respuesta</EnlaceRuta></p> :
      (!comentario || destino) && <form className={css.formulario} onSubmit={e => { e.preventDefault(); void enviar(); }}>
        {destino && <blockquote className={css.cita}><Mensaje item={lista.items.find(item => item.id === destino.id) ?? destino} comentario /></blockquote>}
        <fieldset disabled={enviando || preparando} className={css.campos}>
          {foto ? <><img className={css.fotoPrevia} src={`data:${foto.mime};base64,${foto.base64}`} alt="Vista previa de tu respuesta con foto" />
            {texto && <p>Tu texto queda guardado para otra respuesta.</p>}</>
            : <AreaTexto etiqueta={comentario ? 'Respuesta pública' : 'Mensaje privado'} valor={texto} alCambiar={setTexto} filas={3} />}
          {comentario && permiteFoto && <input type="file" ref={selector} hidden aria-label="Foto para la respuesta" accept={formatosFoto.join(',')}
            onChange={e => { const archivo = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (archivo) void seleccionar(archivo); }} />}
          {preparando && <p role="status">Preparando foto…</p>}
          <div className={css.accionesRespuesta}>
            {comentario && permiteFoto && !foto && <Boton icono="Image" alPulsar={() => selector.current?.click()}>Elegir foto</Boton>}
            {foto && <Boton alPulsar={() => { guardar({ ...borrador, fotos: fotosRestantes() }); setError(''); }}>Quitar foto</Boton>}
            <Boton tipo="submit" variante="primario" deshabilitado={!puedeEnviar || (foto ? !permiteFoto : !texto.trim()) || enviando || preparando} cargando={enviando}>
              {foto ? 'Publicar foto' : comentario ? 'Publicar respuesta' : 'Enviar mensaje'}
            </Boton>
          </div>
        </fieldset>
      </form>}
  </section>;
}

function Hilos({ scope, canal, permiteRespuesta, permiteFoto, activa }: { scope: string; canal: Canal; permiteRespuesta: boolean; permiteFoto: boolean; activa: boolean }) {
  const [hilo, setHilo] = useState<Item | null>(null);
  const primeraLista = useRef(true);
  const [enfocar, setEnfocar] = useState(false);
  const [orden, setOrden] = useState<Orden>('recientes');
  const [ancha, setAncha] = useState(() => window.matchMedia('(min-width: 72rem)').matches);
  const borradores = useRef(new Map<string, Borrador>());
  const botones = useRef(new Map<string, HTMLButtonElement>());
  const verLista = !hilo || ancha;
  const lista = usePagina(scope, rutaHilos(canal), activa && verLista, 60);
  const comentario = canal === 'comentarios';
  useEffect(() => {
    if (!activa || !lista.actualizada || !primeraLista.current) return;
    primeraLista.current = false;
    if (ancha && comentario && !hilo) {
      const inicial = ordenar(lista.items, orden).find(item => (item.comentarios ?? 0) > 0);
      if (inicial) setHilo(inicial);
    }
  }, [activa, ancha, comentario, hilo, lista.actualizada, lista.items, orden]);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 72rem)');
    const ajustar = () => setAncha(media.matches);
    media.addEventListener('change', ajustar);
    return () => media.removeEventListener('change', ajustar);
  }, []);
  const seleccionado = lista.items.find(item => item.id === hilo?.id) ?? hilo;
  const volver = () => {
    setHilo(null);
    if (hilo) window.requestAnimationFrame(() => botones.current.get(hilo.id)?.focus());
  };
  return <div className={css.paneles} hidden={!activa} data-dividido={Boolean(hilo && ancha) || undefined}>
  {verLista && <section className={css.maestro} aria-label={NOMBRES[canal]}>
    <div className={css.cabecera}><h2>{comentario ? 'Tus videos' : NOMBRES[canal]}</h2>
      <Boton icono="RefreshCw" deshabilitado={lista.ocupada || !!lista.reintento} alPulsar={() => void lista.cargar()}>Actualizar</Boton></div>
    <Actualizacion lista={lista} />
    <label className={css.orden}>Ordenar por
      <select value={orden} onChange={evento => setOrden(evento.currentTarget.value as Orden)}>
        <option value="recientes">Más recientes</option><option value="antiguos">Más antiguos</option>
        {comentario && <option value="comentarios">Más comentarios</option>}
      </select></label>
    <ul className={css.lista}>{ordenar(lista.items, orden).map(item => <li key={item.id}>
      <button type="button" className={css.hilo} aria-pressed={hilo?.id === item.id}
        ref={boton => { if (boton) botones.current.set(item.id, boton); else botones.current.delete(item.id); }}
        onClick={() => { primeraLista.current = false; setEnfocar(true); setHilo(item); }}>
        <Portada item={item} video={comentario} /><span className={css.datos}><strong>{item.titulo}</strong>
          {item.texto && item.texto !== item.titulo && <span className={css.extracto}>{item.texto}</span>}
          <span className={css.metadatos}>{fecha(item) && <small>{fecha(item)}</small>}
          {typeof item.comentarios === 'number' && <small><Icono nombre="MessageCircle" tamano={14} />
            {item.comentarios === 1 ? '1 comentario' : item.comentarios + ' comentarios'}</small>}</span>
        </span><Icono nombre="ChevronRight" tamano={16} />
      </button>
    </li>)}</ul>
    <PieLista lista={lista} vacio={comentario ? 'Todavía no hay videos en esta cuenta.' : 'Todavía no hay conversaciones en este canal.'} />
  </section>}
  {seleccionado && <Conversacion key={seleccionado.id} {...{ scope, canal, volver, activa, enfocar, permiteFoto }} hilo={seleccionado} borradores={borradores.current}
    permiteRespuesta={permiteRespuesta && seleccionado.puede_responder !== false} />}
  </div>;
}

function Bandeja({ scope, estado }: { scope: string; estado: Estado }) {
  const [canal, setCanal] = useState<Canal>('comentarios');
  const permiso = estado.canales[canal];
  return <div className={css.pila}>
    <Segmentado<Canal> etiqueta="Canal de la comunidad" opciones={[...opciones]} valor={canal} alCambiar={setCanal} />
    {opciones.map(({ valor }) => estado.canales[valor].conectado && estado.canales[valor].leer &&
      <Hilos key={valor} scope={scope} canal={valor} activa={canal === valor} permiteRespuesta={estado.canales[valor].responder}
        permiteFoto={valor === 'comentarios' && estado.canales[valor].responder_imagen === true} />)}
    {!(permiso.conectado && permiso.leer) &&
      <section className={css.pila}><h2>{NOMBRES[canal]}</h2><div><Chip tono="neutro">{permiso.conectado ? 'Falta permiso de lectura' : 'Sin conectar'}</Chip></div>
        <p>{permiso.conectado ? 'Autoriza la lectura de este canal para ver su contenido.' :
          canal === 'compradores' ? 'Conecta la cuenta vendedora de TikTok Shop para consultar las conversaciones de tu tienda.' : 'Conecta tu perfil mediante TikTok for Business para consultar este canal.'}</p></section>}
    <EnlaceRuta a="/ajustes/comunidad">Administrar conexiones de comunidad</EnlaceRuta>
  </div>;
}

export function PantallaComunidad() {
  return <Pantalla titulo="Comunidad" lista><div className={css.vista}>
    <EncabezadoPantalla titulo="Comunidad" />
    <EstadoCuenta conservarAlVolver>{(scope, estado) => <Bandeja scope={scope} estado={estado} />}</EstadoCuenta>
  </div></Pantalla>;
}
