import { useId, type ReactElement } from 'react';
import type * as C from '@/contrato';
import { BandaKpi, Kpi } from '@/componentes';
import { BandaImporte } from '../../componentes/BandaImporte';
import { kpisVentas, nombrePeriodo, type KpiVentas } from './logica';
import { T } from './textos';
import css from './Ventas.module.css';

const DIRECCION = { sube: 'Sube', baja: 'Baja', igual: 'Sin cambio' } as const;

export function Kpis(p: { tablero: C.DashboardResponse; comparar: boolean; compacto?: boolean }): ReactElement {
  const idEstados = useId();
  const { principal, estados, actividad } = kpisVentas(p.tablero, p.comparar, p.compacto === true);
  const renderKpi = (k: KpiVentas): ReactElement => <Kpi key={k.id} etiqueta={k.etiqueta} valor={k.valor} variacion={k.variacion} {...(k.nota ? { nota: k.nota } : {})} />;
  const variacion = principal.variacion;
  const nota = variacion && variacion.texto !== T.kpi.nuevo
    ? `${DIRECCION[variacion.direccion]} ${variacion.texto}`
    : variacion?.texto ?? principal.nota;

  return (
    <div className={css.kpis}>
      <BandaImporte titulo={principal.etiqueta} valor={principal.valor} periodo={nombrePeriodo(p.tablero.periodo.clave)} nota={nota} />
      <section aria-labelledby={idEstados}>
        <h2 className={css.tituloComision} id={idEstados}>{T.kpi.estados}</h2>
        <div className={css.estadosComision} data-cuatro={estados.length === 4 ? '' : undefined}>{estados.map(renderKpi)}</div>
      </section>
      <BandaKpi titulo={T.kpi.actividad}>{actividad.map(renderKpi)}</BandaKpi>
    </div>
  );
}
