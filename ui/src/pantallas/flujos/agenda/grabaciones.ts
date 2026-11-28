import type { MuestraVista, PlanVideo } from '@/contrato';
import { esPendiente } from '@/dominio';

export type PlanProducto = PlanVideo & { product_id: string; application_id: null };
export type EntradaAgenda = MuestraVista | PlanProducto;

export function esPlanProducto(p: PlanVideo): p is PlanProducto {
  return p.application_id === null && typeof p.product_id === 'string' && p.product_id !== '';
}

export const rutaProducto = (p: PlanProducto) => '/productos/' + encodeURIComponent(p.product_id);
export const tituloPlan = (p: PlanProducto) => p.nombre_corto || p.titulo || 'Producto ' + p.product_id;
export const portadaPlan = (p: PlanProducto) => /^[0-9]{1,25}$/.test(p.product_id) ? '/img/p/' + p.product_id : null;

export function grabacionesPendientes(muestras: readonly MuestraVista[], planes: readonly PlanVideo[]) {
  const conMuestra = muestras.flatMap(m => {
    const fecha = m.avance.fecha_planeada;
    return fecha && esPendiente(m) && m.avance.etapa === 'planeada'
      ? [{ id: m.application_id, fecha, ruta: '/muestras/m/' + encodeURIComponent(m.application_id),
          titulo: m.producto.titulo_corto || m.producto.titulo || 'Prenda ' + m.producto.product_id,
          imagen: m.producto.imagen, detalle: m.tienda?.nombre ?? null }] : [];
  });
  const conProducto = planes.filter(esPlanProducto).flatMap(p => p.fecha_plan && p.estado === 'planeada'
    ? [{ id: p.id, fecha: p.fecha_plan, ruta: rutaProducto(p), titulo: tituloPlan(p), imagen: portadaPlan(p), detalle: 'Producto' }] : []);
  return [...conMuestra, ...conProducto].sort((a, b) => a.fecha.localeCompare(b.fecha));
}
