import type { ReactElement } from 'react';
import isotipo from '../../../spec/assets/isotipo.svg?inline';
import firmaSobreClaro from '../../../spec/assets/logotipo-sobre-claro.svg?inline';
import firmaSobreOscuro from '../../../spec/assets/logotipo.svg?inline';
import css from './Logo.module.css';

export function Logo({ tamano }: { tamano: number }): ReactElement {
  return <img className={css.logo} width={tamano} height={tamano} src={isotipo} alt="" />;
}

export function Firma({ alto, sobreOscuro = false }: { alto: number; sobreOscuro?: boolean }): ReactElement {
  const ancho = Math.round(alto * 239.762 / 44.1);
  if (sobreOscuro) {
    return <img className={css.firma} src={firmaSobreOscuro} alt="CUTGC" width={ancho} height={alto} />;
  }
  return (
    <span className={css.firmaAdaptable} role="img" aria-label="CUTGC">
      <img className={css.sobreClaro} src={firmaSobreClaro} alt="" width={ancho} height={alto} />
      <img className={css.sobreOscuro} src={firmaSobreOscuro} alt="" width={ancho} height={alto} />
    </span>
  );
}
