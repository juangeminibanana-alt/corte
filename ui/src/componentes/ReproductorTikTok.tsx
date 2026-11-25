/**
 * Reproductor oficial bajo demanda. Android lo aísla del puente privilegiado de CUTGC.
 * Póster con [Reproducir aquí]; al pulsar, un <iframe> endurecido:
 *   src="https://www.tiktok.com/player/v1/{contentId}"
 *   sandbox="allow-scripts allow-same-origin allow-presentation"   (sin popups ni navegación superior)
 *   referrerpolicy="strict-origin-when-cross-origin"               (solo en el iframe)
 *   allow="autoplay; fullscreen"
 * Si no carga en 8 s, si no hay internet o si el id no es válido: "No se pudo reproducir aquí" + [Abrir en TikTok].
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { abrirVideoTikTokNativo, esAndroid } from '@/plataforma';
import { Boton } from './Boton';
import { Icono } from './Icono';
import { cx } from './util/clases';
import css from './ReproductorTikTok.module.css';

export const TOPE_CARGA_MS = 15000;
export const SANDBOX_REPRODUCTOR = 'allow-scripts allow-same-origin allow-presentation';
export const REFERRER_REPRODUCTOR = 'strict-origin-when-cross-origin';
export const ALLOW_REPRODUCTOR = 'autoplay; fullscreen';

type Estado = 'poster' | 'cargando' | 'visible' | 'sinConfirmar' | 'listo' | 'fallo';

export interface ReproductorInternoProps {
  contentId: string;
  titulo: string;
  enlace?: string | null | undefined;
  alAbrirFuera: () => void;
  verificar?: (id: string, signal: AbortSignal) => Promise<boolean>;
  className?: string | undefined;
  /** Solo galería: muestra de entrada el respaldo "No se pudo reproducir aquí" (no forma parte de la firma). */
  estadoInicial?: 'poster' | 'fallo' | undefined;
}

export function ReproductorTikTok(p: ReproductorInternoProps): ReactElement {
  const [estado, setEstado] = useState<Estado>(p.estadoInicial ?? 'poster');
  const [idPrevio, setIdPrevio] = useState(p.contentId);
  const [intento, setIntento] = useState(0);
  const iframe = useRef<HTMLIFrameElement>(null);
  const comprobacion = useRef<AbortController | null>(null);
  const [comprobando, setComprobando] = useState(false);
  useEffect(() => {
    setComprobando(false);
    return () => { comprobacion.current?.abort(); comprobacion.current = null; };
  }, [p.contentId]);
  const valido = /^[0-9]{1,22}$/.test(p.contentId);

  // Otro video: vuelve al póster (estado derivado durante el render).
  if (idPrevio !== p.contentId) {
    setIdPrevio(p.contentId);
    setEstado('poster');
  }

  const pendiente = estado === 'cargando' || estado === 'visible';
  useEffect(() => {
    if (!pendiente) return undefined;
    const reloj = window.setTimeout(() => setEstado(e => e === 'visible' ? 'sinConfirmar' : 'fallo'), TOPE_CARGA_MS);
    return () => window.clearTimeout(reloj);
  }, [pendiente, intento]);

  useEffect(() => {
    const recibir = (evento: MessageEvent): void => {
      if (evento.origin !== 'https://www.tiktok.com' || !iframe.current || evento.source !== iframe.current.contentWindow) return;
      const m = evento.data;
      if (!m || m['x-tiktok-player'] !== true) return;
      if (m.type === 'onPlayerReady' || m.type === 'onStateChange' || m.type === 'onCurrentTime') setEstado('listo');
      if (m.type === 'onPlayerError') setEstado(m.value?.errorCode === 3002 ? 'listo' : 'fallo');
      if (m.type === 'onError') setEstado('fallo');
    };
    const sinRed = (): void => { if (iframe.current) setEstado('fallo'); };
    window.addEventListener('message', recibir);
    window.addEventListener('offline', sinRed);
    return () => {
      window.removeEventListener('message', recibir);
      window.removeEventListener('offline', sinRed);
    };
  }, []);

  const reproducir = async (): Promise<void> => {
    if (comprobacion.current) return;
    if (!valido || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      setEstado('fallo');
      return;
    }
    if (p.verificar) {
      const c = new AbortController(); comprobacion.current = c;
      setComprobando(true);
      const tiempo = window.setTimeout(() => c.abort(), TOPE_CARGA_MS);
      try {
        const autorizada = await p.verificar(p.contentId, c.signal);
        if (comprobacion.current !== c) return;
        if (!autorizada || c.signal.aborted) { setEstado('fallo'); return; }
      } catch {
        if (comprobacion.current === c) setEstado('fallo');
        return;
      } finally {
        window.clearTimeout(tiempo);
        if (comprobacion.current === c) { comprobacion.current = null; setComprobando(false); }
      }
    }
    if (esAndroid()) {
      void abrirVideoTikTokNativo(p.contentId, p.enlace).catch(() => setEstado('fallo'));
    } else {
      setIntento(n => n + 1);
      setEstado('cargando');
    }
  };

  return (
    <div className={cx(css.reproductor, p.className)} data-estado={estado}>
      {pendiente || estado === 'sinConfirmar' || estado === 'listo' ? (
        <iframe
          key={intento}
          ref={iframe}
          className={cx(css.iframe, estado !== 'cargando' && css.iframeListo)}
          src={`https://www.tiktok.com/player/v1/${p.contentId}?autoplay=1`}
          title={p.titulo}
          sandbox={SANDBOX_REPRODUCTOR}
          referrerPolicy={REFERRER_REPRODUCTOR}
          allow={ALLOW_REPRODUCTOR}
          allowFullScreen
          onLoad={() => setEstado((e) => (e === 'cargando' ? 'visible' : e))}
          onError={() => setEstado('fallo')}
        />
      ) : null}
      {estado === 'sinConfirmar' ? (
        <div className={css.aviso} role="status">
          <p className={css.texto}>TikTok aún no confirma que el video esté listo.</p>
          <Boton variante="secundario" alPulsar={reproducir}>Reintentar</Boton>
          <Boton variante="fantasma" alPulsar={p.alAbrirFuera}>Abrir en TikTok</Boton>
        </div>
      ) : null}
      {estado === 'poster' ? (
        <div className={css.capa}>
          <span className={css.glifo} aria-hidden="true">
            <Icono nombre="Play" tamano={24} />
          </span>
          <p className={css.texto}>Se reproduce con el reproductor oficial de TikTok.</p>
          <Boton variante="primario" icono="Play" alPulsar={reproducir}>
            {comprobando ? 'Comprobando publicación…' : 'Reproducir aquí'}
          </Boton>
        </div>
      ) : null}
      {estado === 'cargando' ? (
        <div className={css.capa} role="status">
          <span className={cx(css.spinner, 'anim-loop')} aria-hidden="true" />
          <p className={css.texto}>Cargando el video…</p>
        </div>
      ) : null}
      {estado === 'fallo' ? (
        <div className={css.capa} role="alert">
          <span className={css.glifoFallo} aria-hidden="true">
            <Icono nombre="CircleAlert" tamano={24} />
          </span>
          <p className={css.textoFuerte}>No se pudo reproducir aquí</p>
          <p className={css.texto}>Revisa tu conexión o míralo en TikTok.</p>
          <Boton variante="primario" icono="Play" alPulsar={reproducir}>Reintentar</Boton>
          <Boton variante="secundario" iconoFinal="ExternalLink" alPulsar={p.alAbrirFuera}>
            Abrir en TikTok
          </Boton>
        </div>
      ) : null}
    </div>
  );
}
