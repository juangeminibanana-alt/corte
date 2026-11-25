import type { ReactElement } from 'react';
import { Insignia } from '@/componentes';
import type { ConteosTrabajo } from '@/dominio';
import { cx } from '../app/clases';
import { CUENTA, DESTINOS, type IdDestino } from './destinos';
import { CalendarDays, Package } from 'lucide-react';
import { IndicadorSync } from './IndicadorSync';
import { Firma, Logo } from './Logo';
import { T } from './textos';
import css from './BarraLateral.module.css';

export interface InsigniaNav {
  valor: number;
  variante: 'atencion' | 'critica';
  etiqueta: string;
}
export function insigniasNav(c: ConteosTrabajo | null): Partial<Record<IdDestino, InsigniaNav>> {
  const r: Partial<Record<IdDestino, InsigniaNav>> = {};
  if (!c) return r;
  if (c.pendientes > 0) {
    r.catalogo = c.por_vencer_48h > 0
      ? { valor: c.pendientes, variante: 'critica', etiqueta: T.insigniaMuestrasUrgente(c.pendientes, c.por_vencer_48h) }
      : { valor: c.pendientes, variante: 'atencion', etiqueta: T.insigniaMuestras(c.pendientes) };
  }
  if (c.tiendas_por_avisar > 0 || c.promesas_vencidas > 0) {
    r.bandeja = c.promesas_vencidas > 0
      ? { valor: c.tiendas_por_avisar || c.promesas_vencidas, variante: 'critica', etiqueta: T.insigniaTiendasPromesas(c.tiendas_por_avisar, c.promesas_vencidas) }
      : { valor: c.tiendas_por_avisar, variante: 'atencion', etiqueta: T.insigniaTiendas(c.tiendas_por_avisar) };
  }
  return r;
}

const ACCESOS = [
  { a: '/muestras/agenda', texto: 'Agenda de contenido', icono: CalendarDays },
  { a: '/ventas/pedidos', texto: 'Pedidos', icono: Package },
];

export function BarraLateral(p: { modo: 'lateral' | 'riel'; activo: IdDestino | null; insignias: Partial<Record<IdDestino, InsigniaNav>>; demo: boolean; android: boolean; ruta: string }): ReactElement {
  const riel = p.modo === 'riel';
  return <nav className={cx(css.barra, riel ? css.riel : css.lateral)} aria-label={T.navPrincipal} data-nav={p.modo}>
    <a className={css.marca} href="#/inicio" aria-label="CUTGC · Hoy">{riel ? <Logo tamano={32} /> : <Firma alto={26} sobreOscuro />}</a>
    {p.demo ? <p className={css.demo}>{riel ? T.demoCorto : T.demo}</p> : null}
    <ul className={css.lista} role="list">
      {DESTINOS.map(({ id, a, etiqueta, icono: Icono }) => {
        const insignia = p.insignias[id];
        return <li key={id}><a className={css.item} href={'#' + a} data-destino={id} aria-current={p.activo === id ? 'page' : undefined}>
          <span className={css.icono}><Icono size={23} strokeWidth={p.activo === id ? 2.5 : 1.8} aria-hidden="true" /></span>
          <span>{etiqueta}</span>
          {insignia ? <Insignia {...insignia} className={css.insignia!} /> : null}
        </a></li>;
      })}
    </ul>
    {!riel && <ul className={css.accesos} aria-label="Accesos directos">
      {ACCESOS.map(({ a, texto, icono: Icono }) =>
        <li key={a}><a href={'#' + a} aria-current={p.ruta === a ? 'page' : undefined}><Icono size={19} aria-hidden="true" />{texto}</a></li>)}
    </ul>}
    <div className={css.pie}>
      <a className={css.item} href={'#' + CUENTA.a} aria-current={p.activo === CUENTA.id ? 'page' : undefined}>
        <span className={css.icono}><CUENTA.icono size={21} aria-hidden="true" /></span>
        <span>{CUENTA.etiqueta}</span>
      </a>
      <IndicadorSync variante={riel ? 'riel' : 'lateral'} android={p.android} />
    </div>
  </nav>;
}
