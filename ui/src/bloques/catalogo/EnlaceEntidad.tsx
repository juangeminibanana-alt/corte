import type { ReactElement } from 'react';
import { EnlaceRuta } from '@/app';
import type { EntidadNota, EntidadRecordatorio } from '@/contrato';

const destinos = {
  muestra: ['Ver muestra', '/muestras/m/'], tienda: ['Ver tienda', '/tiendas/'], producto: ['Ver producto', '/productos/'],
  video: ['Ver video', '/videos/'], orden: ['Ver pedido', '/ventas/pedidos?pedido='],
} as const;

export function EnlaceEntidad({ entidad, id }: { entidad: EntidadNota | EntidadRecordatorio; id: string | null }): ReactElement {
  if (!id || entidad === 'general') return <span>General</span>;
  if (entidad === 'plan') return <EnlaceRuta a="/muestras/agenda">Ver agenda</EnlaceRuta>;
  const [etiqueta, raiz] = destinos[entidad];
  return <EnlaceRuta a={raiz + encodeURIComponent(id)}>{etiqueta}</EnlaceRuta>;
}
