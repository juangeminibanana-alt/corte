import { useState, type ReactElement } from 'react';
import entrada from '../../../design-system/assets/entrada-estudio.svg?inline';
import css from './IdentEntrada.module.css';

export function IdentEntrada(): ReactElement | null {
  const [visible, setVisible] = useState(true);
  if (!visible) return null;
  return (
    <div className={css.ident} data-ident-entrada="" aria-hidden="true" onAnimationEnd={(event) => {
      if (event.target === event.currentTarget) setVisible(false);
    }}>
      <img src={entrada} alt="" width={300} height={55} />
    </div>
  );
}
