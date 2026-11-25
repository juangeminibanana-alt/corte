import { Chip } from '@/componentes';
import { Fila, Grupo } from './piezas';

export function EsperaTikTok(p: { funcion: string }) {
  return <Grupo><Fila etiqueta={p.funcion} descripcion="Podrás vincular tu cuenta aquí cuando TikTok habilite esta integración para creadores.">
    <Chip tono="neutro">En espera de TikTok</Chip>
  </Fila></Grupo>;
}
