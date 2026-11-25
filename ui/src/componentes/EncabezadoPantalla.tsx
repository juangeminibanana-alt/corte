/** Las secciones comparten composición en ambas plataformas. En los detalles de Android
 * el control Volver acompaña al título al desplazar el contenido. */
import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import type { EncabezadoPantallaProps } from '@firmas/componentes';
import { Icono } from './Icono';
import { cx } from './util/clases';
import { usePlataformaHtml } from './util/entorno';
import { hrefDeRuta } from './util/rutas';
import css from './EncabezadoPantalla.module.css';

function useConScroll(activar: boolean): [RefObject<HTMLDivElement | null>, boolean] {
  const centinela = useRef<HTMLDivElement>(null);
  const [conScroll, setConScroll] = useState(false);
  useEffect(() => {
    const el = centinela.current;
    if (!activar || !el || typeof IntersectionObserver === 'undefined') return undefined;
    const o = new IntersectionObserver(([e]) => setConScroll(e ? !e.isIntersecting && e.boundingClientRect.top < 0 : false), { threshold: [0, 1] });
    o.observe(el);
    return () => o.disconnect();
  }, [activar]);
  return [centinela, conScroll];
}

export function EncabezadoPantalla(p: EncabezadoPantallaProps): ReactElement {
  const plataforma = usePlataformaHtml();
  const detalleAndroid = plataforma === 'android' && !!p.volver;
  const [centinela, conScroll] = useConScroll(detalleAndroid);
  const volver = p.volver ? (
    <a className={css.volver} href={hrefDeRuta(p.volver.a)} aria-label={p.volver.etiqueta ?? 'Volver'}>
      <Icono nombre={plataforma === 'android' ? 'ArrowLeft' : 'ChevronLeft'} tamano={plataforma === 'android' ? 22 : 18} />
      {plataforma === 'android' ? null : <span>{p.volver.etiqueta ?? 'Volver'}</span>}
    </a>
  ) : null;

  if (detalleAndroid) {
    return (
      <>
        <div ref={centinela} className={css.centinela} aria-hidden="true" />
        <header className={cx(css.and, conScroll && css.colapsado, p.className)} data-con-scroll={conScroll ? '' : undefined}>
          <div className={cx(css.fondo, 'glass')} aria-hidden="true" />
          {volver}
          <h1 className={css.tituloAnd}>
            <span className={css.tituloEscala}>{p.titulo}</span>
          </h1>
          {p.acciones ? <div className={css.acciones}>{p.acciones}</div> : null}
        </header>
        {p.contexto ? <p className={css.contextoAnd}>{p.contexto}</p> : null}
      </>
    );
  }

  return (
    <header className={cx(css.seccion, p.className)}>
      {volver}
      <div className={css.textos}>
        <h1 className={css.titulo}>{p.titulo}</h1>
        {p.contexto ? <p className={css.contexto}>{p.contexto}</p> : null}
      </div>
      {p.acciones ? <div className={css.acciones}>{p.acciones}</div> : null}
    </header>
  );
}
