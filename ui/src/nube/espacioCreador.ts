import { createContext, useContext } from 'react';

export type IntegracionesCreador = {
  pedidos: boolean; metricas: boolean; publicaciones: boolean; gestion_videos: boolean;
};

export const enEspera: IntegracionesCreador = { pedidos: false, metricas: false, publicaciones: false, gestion_videos: false };
export const ContextoCreador = createContext<IntegracionesCreador | null>(null);
export function useIntegracionesCreador(): IntegracionesCreador | null { return useContext(ContextoCreador); }

export function integracionesDeSesion(datos: unknown): IntegracionesCreador | null {
  if (!datos || typeof datos !== 'object' || !('espacio_creador' in datos) || datos.espacio_creador !== true) return null;
  if (!('integraciones' in datos) || !datos.integraciones || typeof datos.integraciones !== 'object') return enEspera;
  const i = datos.integraciones;
  return {
    pedidos: 'pedidos' in i && i.pedidos === true,
    metricas: 'metricas' in i && i.metricas === true,
    publicaciones: 'publicaciones' in i && i.publicaciones === true,
    gestion_videos: 'gestion_videos' in i && i.gestion_videos === true,
  };
}
