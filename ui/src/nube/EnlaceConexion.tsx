import { createContext, useContext, type ReactNode } from 'react';
import { Icono } from '@/componentes';
import css from './EnlaceConexion.module.css';

export const ContextoOrigenConexiones = createContext<string | null>(null);
export const useOrigenConexiones = () => useContext(ContextoOrigenConexiones);

export function origenDeConexiones(valor: unknown, origenActual: string): string | null {
  if (typeof valor !== 'string') return null;
  try {
    const url = new URL(valor);
    if (url.protocol !== 'https:' || url.origin === origenActual) return null;
    return valor === url.origin || valor === url.origin + '/' ? url.origin : null;
  } catch {
    return null;
  }
}

const rutas = {
  shop: '/#/ajustes/tiktok',
  metricas: '/#/ajustes/metricas',
  comunidad: '/#/ajustes/comunidad',
  tendencias: '/#/tendencias?conexion=1',
};

export function EnlaceConexion({ destino, nombre, children }: {
  destino: keyof typeof rutas; nombre: string; children: ReactNode;
}) {
  const origen = useOrigenConexiones();
  if (!origen) return <>{children}</>;
  return <div className={css.traspaso}>
    <a href={origen + rutas[destino]} target="_blank" rel="noopener noreferrer">
      Abrir {nombre} en el sitio principal <Icono nombre="ExternalLink" tamano={16} />
    </a>
    <small>Se abre otra pestaña. Usa la misma cuenta de CUTGC y vuelve aquí cuando termines.</small>
  </div>;
}
