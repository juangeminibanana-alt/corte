import { useCallback, useSyncExternalStore } from 'react';
import type { Nota, NotaCrear } from '@/contrato';

export interface BorradorNota {
  texto: string;
  base: Nota | null;
  intento: NotaCrear | null;
  ocupado: boolean;
  pausado: boolean;
  conflicto: Nota | null;
}

const vacio: BorradorNota = { texto: '', base: null, intento: null, ocupado: false, pausado: false, conflicto: null };
const borradores = new Map<string, BorradorNota>();
const oyentes = new Map<string, Set<() => void>>();

export function leerBorrador(clave: string): BorradorNota {
  return borradores.get(clave) ?? vacio;
}

export function actualizarBorrador(clave: string, cambio: Partial<BorradorNota> | null): void {
  if (cambio) borradores.set(clave, { ...leerBorrador(clave), ...cambio });
  else borradores.delete(clave);
  for (const actualizar of oyentes.get(clave) ?? []) actualizar();
}

/** Sólo memoria del proceso; desmontar una ficha suspende su temporizador sin perder el intento. */
export function useBorradorNota(clave: string): BorradorNota {
  const suscribir = useCallback((actualizar: () => void) => {
    const grupo = oyentes.get(clave) ?? new Set<() => void>();
    grupo.add(actualizar);
    oyentes.set(clave, grupo);
    return () => {
      grupo.delete(actualizar);
      if (!grupo.size) oyentes.delete(clave);
    };
  }, [clave]);
  return useSyncExternalStore(suscribir, () => leerBorrador(clave));
}
