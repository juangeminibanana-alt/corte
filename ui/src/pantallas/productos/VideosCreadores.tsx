import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { navegar } from '@/app';
import { Boton, CampoTexto, Icono, Modal, ReproductorTikTok } from '@/componentes';
import { formato } from '@/dominio';
import { abrirExterno, abrirPublicacionTikTok, AYUDA_AUTORIZAR_TIENDA, PERMISOS_GMV_MAX } from '@/plataforma';
import { espacioVerificado } from '../../nube/entorno';
import { fetchCorte } from '../../nube/servicio';
import { Seccion } from './FichaCompleta';
import { cifraCompacta } from './logica';
import css from './VideosCreadores.module.css';

type Video = { id: string; autor: string; descripcion: string; portada: string | null; url: string; vistas: number | null };
type Estado = 'disponible' | 'conectar_business' | 'falta_tienda' | 'sin_permiso' | 'no_disponible';
type Pagina = { estado: Estado; total: number | null; pagina: number; hay_mas: boolean; videos: Video[] };
const avisos = {
  conectar_business: 'Conecta tu cuenta anunciante de TikTok for Business para consultar los videos autorizados por la tienda.',
  falta_tienda: 'La cuenta anunciante conectada necesita la autorización de esta tienda para consultar sus videos.',
  sin_permiso: 'TikTok no concedió a CUTGC el permiso para consultar estos videos. En el portal de TikTok for Business puedes revisar el acceso a GMV Max.',
  no_disponible: 'TikTok no pudo facilitar los videos autorizados para este producto.',
};
const esId = (id: unknown): id is string => typeof id === 'string' && /^\d{1,22}$/.test(id);
export const esIdProducto = (id: string): boolean => /^[1-9][0-9]{0,24}$/.test(id);
const esConteo = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const objeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const esVideo = (v: unknown): v is Video => objeto(v) && esId(v.id) && typeof v.autor === 'string' &&
  typeof v.descripcion === 'string' && typeof v.url === 'string' && (v.vistas === null || esConteo(v.vistas)) &&
  (v.portada === null || typeof v.portada === 'string');
function esPagina(v: unknown, numero: number): v is Pagina {
  return objeto(v) && typeof v.estado === 'string' && (v.estado === 'disponible' || Object.hasOwn(avisos, v.estado)) &&
    v.pagina === numero && (v.total === null || esConteo(v.total)) && typeof v.hay_mas === 'boolean' &&
    Array.isArray(v.videos) && v.videos.every(esVideo) &&
    (v.estado === 'disponible' || (v.videos.length === 0 && v.total === null && !v.hay_mas));
}

function moverFoco(e: KeyboardEvent<HTMLUListElement>) {
  if (!(e.target instanceof HTMLButtonElement)) return;
  const botones = Array.from(e.currentTarget.querySelectorAll('button'));
  const i = botones.indexOf(e.target);
  const direcciones: Record<string, number> = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: botones.length - 1 };
  if (!Object.hasOwn(direcciones, e.key)) return;
  e.preventDefault();
  botones[direcciones[e.key] ?? i]?.focus();
}

/** Las portadas sólo se piden desde el mismo origen y con la cuenta que abrió esta lista. */
function Portada({ ruta, scope }: { ruta: string | null; scope: string }) {
  const [imagen, mostrar] = useState('');
  const marco = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    mostrar('');
    if (!ruta || !marco.current || espacioVerificado() !== scope) return;
    const aborto = new AbortController();
    let blobUrl = '';
    async function cargar(url: string) {
      try {
        const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: aborto.signal,
          headers: { 'X-Corte-Cache-Scope': scope } });
        if (!r.ok || !/^image\/(jpeg|png|webp|avif|gif)(;|$)/i.test(r.headers.get('Content-Type') ?? '')) return;
        const blob = await r.blob();
        if (!aborto.signal.aborted && espacioVerificado() === scope) {
          blobUrl = URL.createObjectURL(blob);
          mostrar(blobUrl);
        }
      } catch { /* La tarjeta conserva su control de reproducción aunque la portada caduque. */ }
    }
    let observador: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === 'function') {
      observador = new IntersectionObserver(entradas => {
        if (entradas.some(e => e.isIntersecting)) { observador?.disconnect(); void cargar(ruta); }
      }, { rootMargin: '100px' });
      observador.observe(marco.current);
    } else void cargar(ruta);
    return () => { observador?.disconnect(); aborto.abort(); if (blobUrl) URL.revokeObjectURL(blobUrl); };
  }, [ruta, scope]);
  return <span ref={marco} className={css.portada}>
    {imagen && <img src={imagen} alt="" decoding="async" onError={() => mostrar('')} />}
    <span className={css.play}><Icono nombre="Play" tamano={18} /></span>
  </span>;
}

function ListaCreadores({ id, scope }: { id: string; scope?: string | undefined }) {
  const [datos, guardar] = useState<Pagina | null>(null);
  const [cargando, ocupado] = useState(false);
  const [error, fallo] = useState('');
  const [errorEnlace, falloEnlace] = useState('');
  const [seleccion, elegir] = useState<string | null>(null);
  const activa = useRef<AbortController | null>(null);
  useEffect(() => {
    ocupado(false);
    return () => { activa.current?.abort(); activa.current = null; };
  }, []);

  const base = '/api/productos/' + id + '/videos-creadores';
  async function cargar(numero: number) {
    if (activa.current) return;
    if (!scope || !/^[a-f0-9]{64}$/.test(scope) || espacioVerificado() !== scope) {
      fallo('Vuelve a iniciar sesión en CUTGC para consultar estos videos.'); return;
    }
    const peticion = new AbortController();
    let mensaje = 'No pudimos conectar con CUTGC. Inténtalo de nuevo.';
    activa.current = peticion;
    ocupado(true); fallo(''); falloEnlace('');
    try {
      const r = await fetchCorte(base + '?pagina=' + numero, { credentials: 'same-origin', cache: 'no-store',
        signal: peticion.signal, headers: { Accept: 'application/json', 'X-Corte-Cache-Scope': scope } });
      if (peticion.signal.aborted || espacioVerificado() !== scope) return;
      if (r.status === 401 || r.status === 403 || r.status === 409) {
        guardar(null);
        mensaje = 'Verifica tu sesión de CUTGC para consultar estos videos.';
        throw new Error();
      }
      if (!r.ok || ['copia', 'sin_conexion'].includes(r.headers.get('X-CH-Fuente') ?? '')) {
        mensaje = r.status === 429 ? 'Se alcanzó el límite de consultas. Vuelve a intentarlo más tarde.' : 'No pudimos consultar los videos de TikTok.';
        throw new Error();
      }
      const d: unknown = await r.json();
      if (!esPagina(d, numero)) {
        mensaje = 'CUTGC no pudo leer esta página de videos.';
        throw new Error();
      }
      if (peticion.signal.aborted || espacioVerificado() !== scope) return;
      const videos = new Map((numero > 1 && d.estado === 'disponible' ? datos?.videos ?? [] : []).map(v => [v.id, v]));
      for (const v of d.videos) if (!videos.has(v.id)) {
        const ruta = base + '/' + v.id + '/portada?pagina=' + numero;
        videos.set(v.id, { ...v, portada: v.portada === ruta ? ruta : null });
      }
      guardar({ ...d, videos: [...videos.values()] });
    } catch {
      if (!peticion.signal.aborted && espacioVerificado() === scope) fallo(mensaje);
    } finally {
      if (activa.current === peticion) { activa.current = null; ocupado(false); }
    }
  }
  async function abrir(destino: Promise<boolean>) {
    falloEnlace('');
    if (!await destino.catch(() => false)) falloEnlace('No se pudo abrir el enlace en este dispositivo.');
  }
  const disponible = datos?.estado === 'disponible';
  const elegido = disponible ? datos.videos.find(v => v.id === seleccion) : undefined;
  const abrirVideo = (v: Video) => abrir(v.url === 'https://www.tiktok.com/player/v1/' + v.id
    ? abrirExterno(v.url) : abrirPublicacionTikTok(v.id, v.url));
  const pagina = disponible ? datos.pagina + 1 : 1;
  const subtitulo = 'Videos autorizados por la tienda' + (disponible && datos.total !== null ? ' (' + formato.numero(datos.total) + ')' : '');
  return <Seccion titulo="Videos de creadores">
    <h3 className={css.subtitulo}>{subtitulo}</h3>
    <p className={css.mensaje}>La ficha de TikTok Shop puede incluir otras publicaciones en «Videos de creadores».</p>
    {disponible && datos.videos.length > 0 && scope && <ul className={css.carrusel} onKeyDown={moverFoco} aria-label="Publicaciones de creadores en TikTok">
      {datos.videos.map(v => {
        const autor = v.autor || 'Creador de TikTok';
        return <li key={v.id}><button type="button" className={css.tarjeta}
          aria-label={'Ver video · ' + autor + (v.descripcion ? ' · ' + v.descripcion : '')}
          onClick={() => { falloEnlace(''); elegir(v.id); }}>
          <Portada ruta={v.portada} scope={scope} />
          <strong>{autor}</strong>
          {v.descripcion && <span className={css.descripcion}>{v.descripcion}</span>}
          {v.vistas !== null && <span className={css.vistas} aria-label={formato.numero(v.vistas) + ' vistas'}><Icono nombre="Eye" tamano={14} />{cifraCompacta(v.vistas)}</span>}
        </button></li>;
      })}
    </ul>}
    {disponible && !datos.videos.length && <p className={css.mensaje} role="status">{datos.total === 0
      ? 'TikTok no devolvió videos autorizados para este producto.' : 'Esta página no contiene videos autorizados para este producto.'}</p>}
    {datos && datos.estado !== 'disponible' && <p className={css.mensaje} role="status">{avisos[datos.estado]}</p>}
    {datos?.estado === 'sin_permiso' && <details className={css.busqueda}>
      <summary>Permisos que necesita CUTGC</summary>
      <p>En TikTok for Business Developers, abre My Apps → CUTGC → Ads Management → GMV MAX.
        Solicita <strong>Store Management</strong> para consultar las tiendas y <strong>Identity And Video</strong> para ver sus publicaciones autorizadas.</p>
    </details>}
    {error && <p role="alert" className={css.mensaje}>{error}</p>}
    {errorEnlace && !elegido && <p role="alert" className={css.mensaje}>{errorEnlace}</p>}
    <div className={css.acciones}>
      <Boton variante="secundario" tamano="sm" iconoFinal="ExternalLink"
        alPulsar={() => void abrir(abrirExterno('https://shop.tiktok.com/mx/pdp/' + id))}>Ver ficha en TikTok</Boton>
      {datos?.estado === 'conectar_business' && <a href="#/tendencias?conexion=1">Conectar TikTok for Business</a>}
      {datos?.estado === 'falta_tienda' && <Boton variante="secundario" tamano="sm" iconoFinal="ExternalLink"
        alPulsar={() => void abrir(abrirExterno(AYUDA_AUTORIZAR_TIENDA))}>Cómo autorizar esta tienda</Boton>}
      {datos?.estado === 'sin_permiso' && <Boton variante="secundario" tamano="sm" iconoFinal="ExternalLink"
        alPulsar={() => void abrir(abrirExterno(PERMISOS_GMV_MAX))}>Revisar permisos en TikTok for Business</Boton>}
      {(!disponible || datos.hay_mas || error) && <Boton variante="secundario" tamano="sm" cargando={cargando} deshabilitado={cargando}
        alPulsar={() => void cargar(pagina)}>{error ? 'Reintentar' : disponible ? 'Ver más' : datos ? 'Volver a comprobar' : 'Ver videos'}</Boton>}
    </div>
    {elegido && <Modal abierto titulo={elegido.autor || 'Video de TikTok'} alCerrar={() => { elegir(null); falloEnlace(''); }}
      ancho={440} pie={<Boton variante="secundario" iconoFinal="ExternalLink" alPulsar={() => void abrirVideo(elegido)}>Ver en TikTok</Boton>}>
      <ReproductorTikTok key={elegido.id} contentId={elegido.id} titulo={elegido.descripcion || 'Video de TikTok'} enlace={elegido.url}
        alAbrirFuera={() => void abrirVideo(elegido)} />
      {errorEnlace && <p role="alert" className={css.mensaje}>{errorEnlace}</p>}
    </Modal>}
  </Seccion>;
}

export function VideosCreadores({ id }: { id: string }) {
  const scope = espacioVerificado();
  return esIdProducto(id) ? <ListaCreadores key={id + ':' + scope} id={id} scope={scope} /> : null;
}

export function BuscarVideosPorId() {
  const [id, cambiar] = useState('');
  const [error, fallo] = useState('');
  return <details className={css.busqueda}><summary>Consultar videos por ID de producto</summary>
    <form onSubmit={e => {
      e.preventDefault();
      const producto = id.trim();
      if (!esIdProducto(producto)) { fallo('Escribe el ID numérico completo del producto.'); return; }
      navegar('/productos/' + producto + '?vista=videos-creadores');
    }}>
      <CampoTexto etiqueta="ID de producto" valor={id} alCambiar={v => { cambiar(v); fallo(''); }} monoespaciado error={error || null} />
      <Boton variante="secundario" tipo="submit">Abrir ficha</Boton>
    </form>
  </details>;
}
