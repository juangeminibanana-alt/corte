import type { ReactElement } from 'react';
import type { ActualidadDashboard, FechaLocal } from '@/contrato';
import { formato } from '@/dominio';
import css from './Resumen.module.css';

const pesos = (centavos: number | null | undefined): string => formato.dinero(centavos, { decimales: true });

export function VentasActuales({ datos, hoy }: { datos: ActualidadDashboard | undefined; hoy: FechaLocal }): ReactElement {
  const dia = datos?.hoy;
  const semana = datos?.semana;
  const pago = datos?.pago_semana;
  const fechaCopia = dia && dia.fecha !== hoy ? formato.fechaCorta(dia.fecha) : null;
  return <section aria-label="Ventas y próximo pago">
    <div className={css.actualidad}>
      <article aria-labelledby="inicio-venta-dia">
        <h2 id="inicio-venta-dia">{fechaCopia ? `Ventas del ${fechaCopia}` : 'Ventas de hoy'}</h2>
        <strong>{pesos(dia?.ventas_centavos)}</strong>
        <p>{dia ? `${formato.numero(dia.pedidos_validos)} ${dia.pedidos_validos === 1 ? 'pedido' : 'pedidos'} · ${formato.numero(dia.unidades)} ${dia.unidades === 1 ? 'producto' : 'productos'}` : 'Esperando la actualización de tus ventas'}</p>
        <p>Comisión estimada {pesos(dia?.comision_estimada_centavos)}</p>
      </article>
      <article aria-labelledby="inicio-venta-semana">
        <h2 id="inicio-venta-semana">Ventas de la semana</h2>
        <strong>{pesos(semana?.ventas_centavos)}</strong>
        <p>{semana ? `${formato.fechaCorta(semana.desde)} – ${formato.fechaCorta(semana.hasta)}` : 'De lunes a domingo'}</p>
        <p>Comisión estimada {pesos(semana?.comision_estimada_centavos)}</p>
      </article>
      <article aria-labelledby="inicio-proximo-pago">
        <h2 id="inicio-proximo-pago">Próximo pago</h2>
        <strong>{pago?.monto_centavos == null ? 'Por confirmar' : pesos(pago.monto_centavos)}</strong>
        <p>{pago && pago.fecha_programada >= hoy ? `Calendario previsto · ${formato.fechaLarga(pago.fecha_programada)}` : 'Calendario habitual · miércoles'}</p>
        <p>Pendiente de liquidar {pesos(datos?.pendiente.comision_por_liquidar_centavos)}. Este saldo puede abarcar varios pagos.</p>
      </article>
    </div>
    <p className={css.corteVentas}>{fechaCopia ? `Copia del ${fechaCopia}. Actualiza para consultar las ventas de hoy.` : 'Pedidos pagados · Horario de Ciudad de México'}</p>
  </section>;
}
