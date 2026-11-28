import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { atras, Pantalla, useParametro } from '@/app';
import { Foto, Icono } from '@/componentes';
import { abrirPaleta } from '../../raiz/capasGlobales';
import { useFeedCuenta } from './useFeedCuenta';
import type { VideoCatalogo } from '@/contrato';
import { prendasDeVideo, type Feed, type PosicionFeed, type Prenda } from './cuenta';
import { EnlaceOriginal } from '../../componentes/EnlaceOriginal';
import { Reproduccion } from './Reproduccion';
import { FichaPrenda } from './FichaPrenda';
import { PautaVideo } from '../videos/Pauta';
import { EstadoCuenta, InicioFeed } from './InicioFeed';
import css from './feed.module.css';

function Clip({ v, usuario, sonido, cambiarSonido, posicion }: { posicion: RefObject<PosicionFeed>; v: VideoCatalogo; usuario: string | null; sonido: boolean; cambiarSonido: () => void }) {
  const [prendas, setPrendas] = useState<Prenda[]>([]), [hoja, setHoja] = useState<'prendas' | 'pauta' | null>(null);
  const [error, setError] = useState(false), [intento, setIntento] = useState(0);
  const cerrar = useCallback(() => setHoja(null), []);
  const tieneVinculos = !!v.ventas || v.muestras_vinculadas.length > 0;
  useEffect(() => {
    if (!tieneVinculos) return;
    const c = new AbortController(); setError(false);
    void prendasDeVideo(v, c.signal).then(lista => { if (!c.signal.aborted) setPrendas(lista); })
      .catch(() => { if (!c.signal.aborted) setError(true); });
    return () => c.abort();
  }, [v, tieneVinculos, intento]);
  const nombre = v.descripcion?.trim() || 'Video publicado';
  const prenda = prendas[0];
  return <>
    <Reproduccion posicion={posicion} id={v.content_id} titulo={nombre} portada={v.portada} enlace={v.enlace} cubierta={hoja !== null} sonido={sonido} />
    <div className={css.detalle}>
      <div className={css.creditos}>{usuario && <span>@{usuario.replace(/^@/, '')}</span>}
        <button type="button" onClick={cambiarSonido} aria-label={sonido ? 'Silenciar video' : 'Activar sonido'} aria-pressed={sonido}>{sonido ? 'Silenciar' : 'Activar sonido'}</button></div>
      <h2 className={css.tituloClip}>{nombre}</h2>
      <div className={css.accionesClip}>
        <EnlaceOriginal id={v.content_id} enlace={v.enlace} className={css.verOriginal} />
        <button type="button" aria-haspopup="dialog" className={css.pautar} onClick={() => setHoja('pauta')}><Icono nombre="Flame" tamano={16} />Pautar video</button>
      </div>
      {prenda && <button type="button" className={css.abrirPrenda} aria-haspopup="dialog" onClick={() => setHoja('prendas')}>
        {prenda.imagen ? <Foto url={prenda.imagen} alt="" anchoCss={40} radio="sm" /> : <Icono nombre="Shirt" />}
        <span>{prendas.length > 1 ? 'Ver ' + prendas.length + ' productos' : prenda.nombre}</span><Icono nombre="ChevronRight" tamano={16} />
      </button>}
      {error && <button className={css.enlace} type="button" onClick={() => setIntento(i => i + 1)}>Volver a cargar productos</button>}
    </div>
    {hoja === 'prendas' && prendas.length > 0 && <FichaPrenda prendas={prendas} cerrar={cerrar} />}
    {hoja === 'pauta' && <PautaVideo video={{ id: v.content_id, titulo: nombre, enlace: v.enlace }} cerrar={cerrar} />}
  </>;
}

function Secuencia({ datos, posicion }: { posicion: RefObject<PosicionFeed>; datos: Extract<Feed, { estado: 'listo' }> }) {
  const area = useRef<HTMLDivElement>(null);
  const [seleccion, seleccionar] = useState(posicion.current.id), [sonido, setSonido] = useState(false);
  const i = Math.max(0, datos.videos.findIndex(v => v.content_id === seleccion));
  const inicio = Math.max(0, i - 1), fin = Math.min(datos.videos.length, i + 2);
  const alto = useRef(0);
  const ir = (n: number) => {
    const el = area.current;
    if (!el || n < 0 || n >= datos.videos.length) return;
    el.scrollTo({ top: n * el.clientHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };
  useLayoutEffect(() => {
    const el = area.current; if (!el) return;
    const anterior = posicion.current.id, n = anterior ? datos.videos.findIndex(v => v.content_id === anterior) : 0;
    const siguiente = Math.max(0, n); el.scrollTop = siguiente * el.clientHeight;
    const tam = new ResizeObserver(() => {
      if (el.clientHeight !== alto.current) { const pos = datos.videos.findIndex(v => v.content_id === posicion.current.id);
        el.scrollTop = Math.max(pos, 0) * el.clientHeight; alto.current = el.clientHeight; }
    }); tam.observe(el); return () => tam.disconnect();
  }, [datos.videos, posicion]);
  useLayoutEffect(() => { const id = datos.videos[i]?.content_id ?? null; if (id !== posicion.current.id) posicion.current = { id, segundo: 0 }; }, [i, datos.videos, posicion]);
  return <>
    <div className={css.cabecera}><div><Volver /><h1>Mis videos</h1><span className={css.contador} aria-live="polite">{i + 1} de {datos.videos.length}</span></div>
      <nav aria-label="Controles del feed"><button type="button" aria-label="Video anterior" disabled={i === 0} onClick={() => ir(i - 1)}><Icono nombre="ChevronDown" className={css.arriba ?? ''} /></button>
        <button type="button" aria-label="Video siguiente" disabled={i === datos.videos.length - 1} onClick={() => ir(i + 1)}><Icono nombre="ChevronDown" /></button>
        <button type="button" aria-label="Buscar en CUTGC" onClick={() => abrirPaleta()}><Icono nombre="Search" /></button></nav></div>
    <div className={css.ventana} data-ventana-feed="" ref={area} tabIndex={0} role="region" aria-label="Videos de mi cuenta" onKeyDown={e => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); ir(i + (e.key === 'ArrowDown' ? 1 : -1)); }
    }} onScroll={e => { const el = e.currentTarget; if (el.clientHeight > 0) { const siguiente = Math.min(datos.videos.length - 1, Math.max(0, Math.round(el.scrollTop / el.clientHeight))); seleccionar(datos.videos[siguiente]?.content_id ?? null); } }}>
      {inicio > 0 && <div aria-hidden="true" style={{ height: inicio * 100 + '%' }} />}
      {datos.videos.slice(inicio, fin).map((v, j) => <article key={v.content_id} className={css.clip} aria-hidden={inicio + j !== i}>
        {inicio + j === i ? <Clip posicion={posicion} v={v} usuario={datos.usuario} sonido={sonido} cambiarSonido={() => setSonido(s => !s)} />
          : v.portada ? <Foto url={v.portada} alt="" anchoCss={420} className={css.poster ?? ''} /> : null}</article>)}
      {fin < datos.videos.length && <div aria-hidden="true" style={{ height: (datos.videos.length - fin) * 100 + '%' }} />}
    </div>
  </>;
}

function Volver() {
  return <button type="button" aria-label="Volver" onClick={atras}><Icono nombre="ChevronLeft" /></button>;
}

export function PantallaFeed() {
  const [pedido] = useParametro('video');
  const cuenta = useFeedCuenta();
  return pedido === null ? <InicioFeed {...cuenta} /> : <FeedDeRuta key={pedido} pedido={pedido} {...cuenta} />;
}

function FeedDeRuta({ pedido, datos, actualizar }: { pedido: string; datos: Feed; actualizar: () => void }) {
  const posicion = useRef<PosicionFeed>({ id: pedido, segundo: 0 });
  useLayoutEffect(() => {
    if (datos.estado !== 'cargando' && datos.estado !== 'listo') posicion.current = { id: pedido, segundo: 0 };
  }, [datos.estado, pedido]);
  if (datos.estado === 'listo' && datos.videos.some(v => v.content_id === pedido)) {
    return <Pantalla titulo="Mis videos" lista className={css.feed!}><Secuencia datos={datos} posicion={posicion} /></Pantalla>;
  }
  return <Pantalla titulo="Mis videos" lista={datos.estado !== 'cargando'} className={css.feed!}>
    <div className={css.cabecera}><div><Volver /><h1>Mis videos</h1></div>
      <button type="button" aria-label="Buscar en CUTGC" onClick={() => abrirPaleta()}><Icono nombre="Search" /></button>
    </div>
    <div className={css.vacio}>
      {datos.estado === 'listo' ? <div role="status">
        <h2>Video no disponible</h2><p>Esta publicación no está en el catálogo público de tu cuenta conectada.</p>
      </div> : <EstadoCuenta datos={datos} actualizar={actualizar} />}
      <a href="#/inicio">Ir a Hoy</a>
    </div>
  </Pantalla>;
}
