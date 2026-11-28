import { useState } from 'react';
import type { PlanVideoCambios } from '@/contrato';
import { Boton, Foto, useToast } from '@/componentes';
import { useAcciones } from '@/datos';
import { hoyLocal } from '@/dominio';
import { ETIQUETA_ETAPA } from '../../../dominio/vocabulario';
import { portadaPlan, rutaProducto, tituloPlan, type PlanProducto } from './grabaciones';
import css from './Agenda.module.css';

export function TarjetaPlanProducto({ plan }: { plan: PlanProducto }) {
  const { editarPlan } = useAcciones();
  const toast = useToast();
  const [fecha, setFecha] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  async function guardar(cambios: Omit<PlanVideoCambios, 'rev'>) {
    if (guardando) return;
    setGuardando(true);
    try {
      const r = await editarPlan(plan.id, { ...cambios, rev: plan.rev });
      if (r.estado === 'aplicada' || r.estado === 'en_cola') {
        setFecha(null);
        toast.mostrar({ texto: r.estado === 'en_cola' ? 'Cambio pendiente de sincronizar.' : 'Plan actualizado.',
          tono: 'ok', accion: { etiqueta: 'Deshacer', alPulsar: () => void r.deshacer() } });
      } else toast.mostrar({ texto: r.error?.mensaje ?? 'No se pudo actualizar el plan.', tono: 'error' });
    } catch { toast.mostrar({ texto: 'No se pudo actualizar el plan.', tono: 'error' }); }
    finally { setGuardando(false); }
  }
  return <li className={css.tarjetaProducto}>
    <a href={'#' + rutaProducto(plan)}><Foto url={portadaPlan(plan)} alt="" anchoCss={52} proporcion="1:1" radio="sm" />
      <span><small>{ETIQUETA_ETAPA[plan.estado]}</small>{tituloPlan(plan)}</span></a>
    {fecha !== null ? <form onSubmit={e => { e.preventDefault(); if (fecha) void guardar({ estado: 'planeada', fecha_plan: fecha }); }}>
      <label>Fecha de grabación<input type="date" required value={fecha} onChange={e => setFecha(e.target.value)} /></label>
      <button type="submit" disabled={!fecha || guardando}>Guardar fecha</button>
      <button type="button" disabled={guardando} onClick={() => setFecha(null)}>Cancelar</button>
    </form> : <div>
      {['por_planear', 'planeada'].includes(plan.estado) && <Boton variante="fantasma" tamano="sm" deshabilitado={guardando}
        alPulsar={() => setFecha(plan.fecha_plan ?? hoyLocal())}>{plan.fecha_plan ? 'Cambiar fecha' : 'Asignar fecha'}</Boton>}
      {plan.estado === 'planeada' && <Boton variante="secundario" tamano="sm" deshabilitado={guardando}
        alPulsar={() => void guardar({ estado: 'video_listo', fecha_video_listo: hoyLocal() })}>Marcar video listo</Boton>}
      {['video_listo', 'programada'].includes(plan.estado) && <Boton variante="secundario" tamano="sm" deshabilitado={guardando}
        alPulsar={() => void guardar({ estado: 'publicada', fecha_publicada: hoyLocal() })}>Ya lo publiqué</Boton>}
    </div>}
  </li>;
}
