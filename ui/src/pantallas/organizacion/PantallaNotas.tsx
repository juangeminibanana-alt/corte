import type { ReactElement } from 'react';
import { Pantalla } from '@/app';
import { EncabezadoPantalla } from '@/componentes';
import { ListaNotas } from '@/bloques';
import { useConsulta } from '@/datos';
import css from './organizacion.module.css';

export function PantallaNotas(): ReactElement {
  const consulta = useConsulta('notas', {});
  return <Pantalla titulo="Notas" lista={!!consulta.datos || !!consulta.error} className={css.pagina}>
    <EncabezadoPantalla titulo="Notas" volver={{ a: '/bandeja', etiqueta: 'Actividad' }} />
    <ListaNotas entidad="general" entidadId={null} todas titulo="Mis notas" />
  </Pantalla>;
}
