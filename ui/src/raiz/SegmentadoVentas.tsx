import type { ReactElement } from 'react';
import { Segmentado } from '@/componentes';
import { navegar } from '../app/navegacion';
import { cx } from '../app/clases';
import type { SegmentoVentas } from './destinos';
import css from './Marco.module.css';

const OPCIONES: Array<{ valor: SegmentoVentas; etiqueta: string }> = [
  { valor: 'ventas', etiqueta: 'Resumen' },
  { valor: 'ventas/pedidos', etiqueta: 'Pedidos' },
];
export function SegmentadoVentas(p: { valor: SegmentoVentas; compacto?: boolean }): ReactElement {
  return <div className={css.segmentado} data-segmentado-ventas="">
    <Segmentado opciones={OPCIONES} valor={p.valor} alCambiar={v => navegar('/' + v, { reemplazar: true })}
      etiqueta="Vistas de ventas" anchoCompleto={p.compacto ?? false} className={cx(css.segmentadoControl)} />
  </div>;
}
