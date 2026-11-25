import type { ReactElement } from 'react';
import { Insignia } from '@/componentes';
import { cx } from '../app/clases';
import type { InsigniaNav } from './BarraLateral';
import { DESTINOS, type IdDestino } from './destinos';
import { T } from './textos';
import css from './BarraInferior.module.css';

export function BarraInferior(p: { activo: IdDestino | null; insignias: Partial<Record<IdDestino, InsigniaNav>>; oculta: boolean }): ReactElement {
  return <nav className={cx(css.barra, p.oculta && css.oculta)} aria-label={T.navPrincipal} data-nav="inferior" aria-hidden={p.oculta || undefined}>
    <ul className={css.lista} role="list">
      {DESTINOS.map(({ id, a, etiqueta, icono: Icono }) => {
        const insignia = p.insignias[id];
        return <li key={id}>
          <a className={css.destino} data-destino={id} href={'#' + a} aria-current={p.activo === id ? 'page' : undefined} tabIndex={p.oculta ? -1 : undefined}>
            <span className={css.icono}><Icono size={23} strokeWidth={p.activo === id ? 2.5 : 1.8} aria-hidden="true" />
              {insignia ? <Insignia {...insignia} className={css.insignia!} /> : null}
            </span>
            <span className={css.etiqueta}>{etiqueta}</span>
          </a>
        </li>;
      })}
    </ul>
  </nav>;
}
