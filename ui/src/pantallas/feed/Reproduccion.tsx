import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { abrirPublicacionTikTok, esAndroid } from '@/plataforma';
import { FotoBase } from '../../componentes/Foto';
import { ordenarVideoFeed } from '../../plataforma/videoFeed';
import { Icono } from '@/componentes';
import { SANDBOX_REPRODUCTOR, REFERRER_REPRODUCTOR, TOPE_CARGA_MS } from '../../componentes/ReproductorTikTok';
import css from './feed.module.css';
import type { PosicionFeed } from './cuenta';

const ORIGEN = 'https://www.tiktok.com';
type Estado = 'cargando' | 'listo' | 'reproduciendo' | 'pausado' | 'fallo';

export function Reproduccion(p: { id: string; titulo: string; portada: string | null; enlace: string | null; cubierta: boolean; sonido: boolean; posicion: RefObject<PosicionFeed> }) {
  const nativo = esAndroid();
  const superficie = useRef<HTMLDivElement>(null), marco = useRef<HTMLIFrameElement>(null);
  const [estado, setEstado] = useState<Estado>('cargando');
  const [play, setPlay] = useState(true), [intento, setIntento] = useState(0), [pulso, setPulso] = useState(0);
  const deseaReproducir = useRef(true);
  const [falloExterno, setFalloExterno] = useState(false);
  const actualizar = useRef<() => void>(() => undefined);

  useEffect(() => {
    let listo = false, ultimoTiempo = 0;
    function anotar(t: unknown) {
      if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || p.posicion.current.id !== p.id) return;
      if (deseaReproducir.current && t > ultimoTiempo) setEstado('reproduciendo');
      ultimoTiempo = t;
      p.posicion.current.segundo = t;
    }
    const recibir = (e: MessageEvent) => {
      if (nativo || e.origin !== ORIGEN || !marco.current || e.source !== marco.current.contentWindow || e.data?.['x-tiktok-player'] !== true) return;
      const { type, value } = e.data;
      if (type === 'onCurrentTime') anotar(value?.currentTime);
      if (type === 'onPlayerReady') {
        const memoria = p.posicion.current;
        if (!listo && memoria.id === p.id && memoria.segundo > 0) marco.current.contentWindow?.postMessage({ 'x-tiktok-player': true, type: 'seekTo', value: memoria.segundo }, ORIGEN);
        listo = true; setEstado(s => s === 'cargando' ? 'listo' : s); actualizar.current();
      }
      if (type === 'onStateChange' && (value === 1 || value === 2)) setEstado(value === 1 && deseaReproducir.current ? 'reproduciendo' : 'pausado');
      if (type === 'onPlayerError' || type === 'onError') setEstado(value?.errorCode === 3002 ? 'pausado' : 'fallo');
    };
    const desdeNativo = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (!nativo || d?.id !== p.id) return;
      if (d.estado === 'tiempo') { anotar(d.segundo); return; }
      if (!['listo', 'reproduciendo', 'pausado', 'fallo'].includes(d.estado)) return;
      if (d.estado === 'reproduciendo' && !deseaReproducir.current) return;
      setEstado(s => d.estado === 'listo' && s !== 'cargando' ? s : d.estado as Estado);
    };
    window.addEventListener('message', recibir);
    window.addEventListener('creatorhub-feed-player', desdeNativo);
    return () => { window.removeEventListener('message', recibir); window.removeEventListener('creatorhub-feed-player', desdeNativo); };
  }, [p.id, p.posicion, intento, nativo]);

  // Un marco listo sólo confirma que cargó el reproductor. TikTok debe confirmar reproducción o pausa.
  useEffect(() => {
    if (p.cubierta || (estado !== 'cargando' && !(estado === 'listo' && play))) return;
    const espera = window.setTimeout(() => setEstado('fallo'), TOPE_CARGA_MS);
    return () => window.clearTimeout(espera);
  }, [estado, play, p.cubierta, pulso, intento]);

  const fallo = estado === 'fallo';
  useLayoutEffect(() => {
    const el = superficie.current;
    if (!el) return;
    if (fallo) { if (nativo) ordenarVideoFeed({ id: p.id, accion: 'cerrar' }); return; }
    let turno = 0;
    const colocar = () => {
      const caja = el.getBoundingClientRect(), ventana = el.closest('[data-ventana-feed]')?.getBoundingClientRect();
      const oculta = p.cubierta || document.hidden || document.documentElement.hasAttribute('data-overlay')
        || !ventana || caja.top < ventana.top - 1 || caja.bottom > ventana.bottom + 1;
      if (nativo) {
        const enviado = ordenarVideoFeed(oculta ? { id: p.id, accion: 'ocultar' } : { id: p.id, accion: 'mostrar', x: Math.max(0, caja.left), y: Math.max(0, caja.top),
          ancho: caja.width, alto: caja.height, visor: window.innerWidth, play, sonido: p.sonido, segundo: p.posicion.current.id === p.id ? p.posicion.current.segundo : 0 });
        if (!enviado) setEstado('fallo');
      } else {
        const enviar = (type: string) => marco.current?.contentWindow?.postMessage({ 'x-tiktok-player': true, type }, ORIGEN);
        enviar(p.sonido ? 'unMute' : 'mute'); enviar(!oculta && play ? 'play' : 'pause');
      }
    };
    const reagendar = () => { cancelAnimationFrame(turno); turno = requestAnimationFrame(colocar); };
    const reanudar = () => {
      if (nativo) { setEstado('cargando'); colocar(); }
    };
    actualizar.current = colocar; colocar();
    window.addEventListener('creatorhub-reanudar', reanudar);
    const tam = new ResizeObserver(reagendar); tam.observe(el);
    const capas = new MutationObserver(colocar); capas.observe(document.documentElement, { attributes: true, attributeFilter: ['data-overlay'] });
    window.addEventListener('scroll', reagendar, true); document.addEventListener('visibilitychange', colocar); window.addEventListener('resize', reagendar);
    return () => { window.removeEventListener('creatorhub-reanudar', reanudar); tam.disconnect(); capas.disconnect(); cancelAnimationFrame(turno); window.removeEventListener('scroll', reagendar, true);
      document.removeEventListener('visibilitychange', colocar); window.removeEventListener('resize', reagendar); };
  }, [p.id, p.cubierta, p.sonido, p.posicion, play, pulso, nativo, intento, fallo]);

  useLayoutEffect(() => () => { if (nativo) ordenarVideoFeed({ id: p.id, accion: 'cerrar' }); }, [p.id, nativo]);

  function alternar() {
    if (fallo) { deseaReproducir.current = true; setFalloExterno(false); setEstado('cargando'); setPlay(true); setIntento(n => n + 1); return; }
    const siguiente = estado !== 'reproduciendo';
    deseaReproducir.current = siguiente;
    setEstado(siguiente ? 'listo' : 'pausado');
    setPlay(siguiente); setPulso(n => n + 1);
  }
  const accion = fallo ? 'Volver a cargar el video' : estado === 'reproduciendo' ? 'Pausar video' : 'Reproducir video';
  return <div ref={superficie} className={css.superficie}>
    {!nativo && !fallo && <iframe key={intento} ref={marco} src={ORIGEN + '/player/v1/' + p.id + '?controls=0&loop=1&rel=0'}
      title={p.titulo} tabIndex={-1} sandbox={SANDBOX_REPRODUCTOR} referrerPolicy={REFERRER_REPRODUCTOR} allow="autoplay"
      onError={() => setEstado('fallo')} />}
    {(estado === 'cargando' || estado === 'listo' || fallo) && p.portada &&
      <div className={css.portadaClip}><FotoBase url={p.portada} alt="" anchoCss={530} llenar respaldo={<></>} /></div>}
    {(estado === 'cargando' || (estado === 'listo' && play)) && <span className={css.estadoClip} role="status">Cargando video…</span>}
    <button type="button" className={css.tocar} tabIndex={-1} aria-hidden="true" onClick={alternar}>
      {fallo ? <span className={css.fallo}><Icono nombre="RefreshCw" /><strong>No se pudo reproducir</strong><span>Volver a intentar</span></span> : null}
    </button>
    {fallo && <div className={css.salidaClip}>
      <button type="button" onClick={() => { void abrirPublicacionTikTok(p.id, p.enlace).then(ok => setFalloExterno(!ok)); }}>Abrir en TikTok</button>
      {falloExterno && <span role="alert">No se pudo abrir TikTok.</span>}
    </div>}
    <button type="button" className={css.controlPlay} onClick={alternar} aria-label={accion}>
      <Icono nombre={fallo ? 'RefreshCw' : estado === 'reproduciendo' ? 'Pause' : 'Play'} tamano={18} />
      {estado === 'pausado' && <span>Reproducir</span>}
    </button>
  </div>;
}
