import type { PlataformaUi } from '@/plataforma';
import type { ClaseAncho } from '@firmas/app';
import { House, Clapperboard, Shirt, ChartNoAxesCombined, Inbox, UserRound, type LucideIcon } from 'lucide-react';

export type IdDestino = 'inicio' | 'catalogo' | 'crear' | 'ventas' | 'bandeja' | 'perfil';
export interface DestinoNav {
  id: IdDestino;
  a: string;
  etiqueta: string;
  icono: LucideIcon;
}

export const CUENTA: DestinoNav = { id: 'perfil', a: '/perfil', etiqueta: 'Cuenta', icono: UserRound };

export const DESTINOS: readonly DestinoNav[] = [
  { id: 'inicio', a: '/inicio', etiqueta: 'Hoy', icono: House },
  { id: 'crear', a: '/crear', etiqueta: 'Contenido', icono: Clapperboard },
  { id: 'catalogo', a: '/productos', etiqueta: 'Prendas', icono: Shirt },
  { id: 'ventas', a: '/ventas', etiqueta: 'Ventas', icono: ChartNoAxesCombined },
  { id: 'bandeja', a: '/bandeja', etiqueta: 'Actividad', icono: Inbox },
];

export function destinoActivo(ruta: string): IdDestino | null {
  if (ruta === '/muestras/avisos') return 'bandeja';
  if (['/muestras/agenda', '/muestras/plan', '/muestras/sesion'].includes(ruta)) return 'crear';
  switch (ruta.split('/')[1]) {
    case 'inicio': case 'hoy': return 'inicio';
    case 'productos': case 'tiendas': case 'muestras': return 'catalogo';
    case 'crear': case 'ia': case 'videos': case 'tendencias': return 'crear';
    case 'bandeja': case 'comunidad': case 'chat': case 'recordatorios': case 'notas': return 'bandeja';
    case 'ventas': return 'ventas';
    case 'perfil': case 'ajustes': return 'perfil';
    default: return null;
  }
}
export type ModoNav = 'lateral' | 'riel' | 'inferior' | 'ninguna';
export function modoNav(e: { plataforma: PlataformaUi; clase: ClaseAncho; completa: boolean; detalleMuestra: boolean }): ModoNav {
  if (e.completa) return 'ninguna';
  if (e.clase === 'compacta') return 'inferior';
  if (e.clase === 'media') return 'riel';
  return e.plataforma === 'android' ? 'riel' : 'lateral';
}
export type SegmentoVentas = 'ventas' | 'ventas/pedidos';
export function segmentoVentas(ruta: string): SegmentoVentas | null {
  if (ruta === '/ventas') return 'ventas';
  if (ruta === '/ventas/pedidos') return 'ventas/pedidos';
  return null;
}
