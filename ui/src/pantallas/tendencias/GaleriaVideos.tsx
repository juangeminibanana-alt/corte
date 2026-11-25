import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { usePlataforma } from '@/app';
import { Boton, Icono, Modal, ReproductorTikTok } from '@/componentes';
import { abrirPublicacionTikTok, enlacePublicacionTikTok } from '@/plataforma';
import { cargarFichaVideo, enlaceTikTok, type FichaVideo, type Video, type VideoEnTendencia } from './servicio';
import css from './tendencias.module.css';

const numeros = new Intl.NumberFormat('es-MX', { notation: 'compact', maximumFractionDigits: 1 });
const fecha = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
const nombreHashtag = (nombre: string) => nombre.startsWith('#') ? nombre : '#' + nombre;
type Fila = Video | VideoEnTendencia;
type LecturaFicha = { ficha: FichaVideo; version: number };

function autorVideo(video: Video): string | null {
  const url = enlaceTikTok(video.enlace);
  const usuario = url && new URL(url).pathname.match(/^\/(@[\w.]+)\/video\//)?.[1];
  if (usuario) return usuario;
  const autor = typeof video.autor === 'string' ? video.autor.trim() : '';
  return /^[a-z\d_.]+$/i.test(autor) ? '@' + autor : autor || null;
}

function tituloVideo(video: Video, numero: number): string {
  if (typeof video.titulo === 'string' && video.titulo.trim()) return video.titulo.trim();
  return autorVideo(video) ?? 'Video ' + numero;
}

function EnlaceVideo({ video }: { video: Video }) {
  const plataforma = usePlataforma();
  const [error, avisar] = useState(false);
  const enlace = enlacePublicacionTikTok(video.id, video.enlace);
  if (!enlace) return null;
  const abrir = async (evento: MouseEvent<HTMLAnchorElement>) => {
    if (plataforma === 'navegador' || evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.altKey) return;
    evento.preventDefault();
    avisar(!await abrirPublicacionTikTok(video.id, enlace));
  };
  return <>
    <a className={css.enlaceVideo} href={enlace} onClick={abrir} target="_blank" rel="noopener noreferrer">
      Abrir video en TikTok <Icono nombre="ExternalLink" tamano={14} />
    </a>
    {error && <span role="alert">No se pudo abrir TikTok.</span>}
  </>;
}

function Portada({ video }: { video: Video }) {
  const [fallida, fallo] = useState<string | null>(null);
  const ruta = '/api/tendencias/videos/' + video.id + '/portada';
  if (video.portada_url !== ruta || fallida === ruta) return <span className={css.sinPortada}>
    <Icono nombre="Clapperboard" tamano={24} /><span>Sin portada</span>
  </span>;
  return <img src={ruta} alt="" loading="lazy" decoding="async" onError={() => fallo(ruta)} />;
}

function ContextoVideo({ video }: { video: Fila }) {
  const fechaValida = typeof video.publicado_at === 'number' && video.publicado_at > 0 && video.publicado_at < 1e11;
  const metrics = [[video.vistas, 'vistas'], [video.likes, 'Me gusta'], [video.comentarios, 'comentarios']] as const;
  return <>
    {'hashtags' in video && <p className={css.etiquetas}>{video.hashtags.map(nombreHashtag).join(' · ')}</p>}
    <div className={css.metricas}>
      {metrics.map(([valor, etiqueta]) => typeof valor === 'number' && Number.isFinite(valor) && valor >= 0
        ? <span key={etiqueta} title={valor.toLocaleString('es-MX') + ' ' + etiqueta}>{numeros.format(valor)} {etiqueta}</span> : null)}
      {fechaValida && <time dateTime={new Date(video.publicado_at! * 1000).toISOString()}>{fecha.format(video.publicado_at! * 1000)}</time>}
    </div>
  </>;
}

function Tarjeta({ original, lectura, version, numero, seleccionado, elegir, guardar }: {
  original: Fila; lectura: LecturaFicha | undefined; version: number; numero: number; seleccionado: boolean;
  elegir: () => void; guardar: (id: string, ficha: FichaVideo | null, version: number) => void;
}) {
  const elemento = useRef<HTMLLIElement>(null);
  const { id, portada_url } = original;
  const consultar = portada_url === '/api/tendencias/videos/' + id + '/portada' && lectura?.version !== version;
  useEffect(() => {
    const nodo = elemento.current;
    if (!consultar || !nodo) return;
    const ctrl = new AbortController();
    const leer = () => {
      void cargarFichaVideo(id, ctrl.signal).then(datos => {
        if (!ctrl.signal.aborted) guardar(id, datos, version);
      }).catch(() => {
        if (!ctrl.signal.aborted) guardar(id, null, version);
      });
    };
    if (typeof IntersectionObserver !== 'function') {
      leer();
      return () => ctrl.abort();
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      leer();
    }, { rootMargin: '64px 0px' });
    observer.observe(nodo);
    return () => { observer.disconnect(); ctrl.abort(); };
  }, [consultar, id, version, guardar]);
  const video = lectura ? { ...original, ...lectura.ficha } : original;
  const titulo = tituloVideo(video, numero);
  const autor = autorVideo(video);
  const puesto = 'puesto' in video ? video.puesto : numero;
  return <li className={css.tarjeta} ref={elemento}>
    <button type="button" className={css.abrirFicha} aria-label={'Ver ' + titulo} aria-haspopup="dialog" aria-pressed={seleccionado} onClick={elegir}>
      <span className={css.marco}>
        {consultar && !lectura ? <span className={css.sinPortada} aria-hidden="true"><Icono nombre="Clapperboard" tamano={24} /></span> : <Portada key={lectura?.version} video={video} />}
        <span className={css.puesto} aria-label={'Puesto ' + puesto}>#{puesto}</span>
        <span className={css.ver}><Icono nombre="Play" tamano={16} /></span>
      </span>
      <span className={css.tituloVideo}>{titulo}</span>
    </button>
    {autor && autor !== titulo && <p className={css.autor}>{autor}</p>}
    <ContextoVideo video={video} />
    <EnlaceVideo video={video} />
  </li>;
}

export function GaleriaVideos({ items, tendencias = false, version = 0 }: { items: Fila[]; tendencias?: boolean; version?: number | undefined }) {
  const [id, elegir] = useState<string | null>(null);
  const [limite, ampliar] = useState(12);
  const [error, avisar] = useState(false);
  const [fichas, ponerFichas] = useState<Record<string, LecturaFicha>>({});
  const guardar = useCallback((id: string, ficha: FichaVideo | null, version: number) => {
    ponerFichas(previo => ({ ...previo, [id]: { ficha: ficha ?? previo[id]?.ficha ?? {}, version } }));
  }, []);
  const indice = items.findIndex(v => v.id === id);
  const original = items[indice];
  const video = original ? { ...original, ...fichas[original.id]?.ficha } : undefined;
  const seleccionar = (nuevo: string | null) => { avisar(false); elegir(nuevo); };
  const titulo = video ? tituloVideo(video, indice + 1) : '';
  if (!items.length) return <p className={css.estado} role="status">{tendencias
    ? 'TikTok no devolvió videos de los hashtags en tendencia para este país y período.'
    : 'TikTok no devolvió videos de este hashtag para el país y período seleccionados.'}</p>;
  return <>
    <ol className={css.galeria} aria-label={tendencias ? 'Videos en tendencia' : 'Videos relacionados'}>
      {items.slice(0, Math.max(limite, indice + 1)).map((v, i) =>
        <Tarjeta key={v.id} original={v} lectura={fichas[v.id]} version={version} numero={i + 1} seleccionado={id === v.id}
          elegir={() => seleccionar(v.id)} guardar={guardar} />)}
    </ol>
    {Math.max(limite, indice + 1) < items.length && <Boton variante="secundario"
      alPulsar={() => ampliar(Math.max(limite, indice + 1) + 12)}>Mostrar más videos</Boton>}
    {video && <Modal abierto titulo={titulo} alCerrar={() => seleccionar(null)} ancho={440}>
      <div className={css.ficha}>
        <ReproductorTikTok key={video.id} contentId={video.id} titulo={titulo + ' de TikTok'} enlace={video.enlace}
          alAbrirFuera={async () => avisar(!await abrirPublicacionTikTok(video.id, video.enlace))} />
        <ContextoVideo video={video} /><EnlaceVideo video={video} />
        {error && <p role="alert">No se pudo abrir el enlace de TikTok.</p>}
        <div className={css.controles}>
          <button type="button" aria-label="Video anterior" disabled={!items[indice - 1]} onClick={() => seleccionar(items[indice - 1]!.id)}>Anterior</button>
          <span aria-live="polite">{indice + 1} de {items.length}</span>
          <button type="button" aria-label="Video siguiente" disabled={!items[indice + 1]} onClick={() => seleccionar(items[indice + 1]!.id)}>Siguiente</button>
        </div>
      </div>
    </Modal>}
  </>;
}
