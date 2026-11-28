import { useMemo } from 'react';
import { useConsulta } from '@/datos';
import { PARAMS_PENDIENTES } from '../../../raiz/datosMarco';
import { grabacionesPendientes } from './grabaciones';

export function useGrabaciones() {
  const muestras = useConsulta('muestras', PARAMS_PENDIENTES);
  const planes = useConsulta('plan', {});
  const items = useMemo(() => grabacionesPendientes(muestras.datos?.items ?? [], planes.datos?.items ?? []), [muestras.datos, planes.datos]);
  return {
    items, listo: !!(muestras.datos && planes.datos), error: muestras.error || planes.error,
    guardada: muestras.fuente === 'copia' || planes.fuente === 'copia',
    refrescar() { for (const recargar of new Set([muestras.refrescar, planes.refrescar])) void recargar(); },
  };
}
