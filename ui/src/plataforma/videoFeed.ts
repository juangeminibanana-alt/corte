import { puenteAndroid } from './puentes';

export type OrdenFeed = { id: string; accion: 'cerrar' | 'ocultar' } | {
  id: string; accion: 'mostrar'; x: number; y: number; ancho: number; alto: number; visor: number; play: boolean; sonido: boolean; segundo: number;
};

export function ordenarVideoFeed(orden: OrdenFeed): boolean {
  const puente = puenteAndroid();
  if (!puente?.feedVideo) return false;
  puente.feedVideo(JSON.stringify(orden));
  return true;
}
