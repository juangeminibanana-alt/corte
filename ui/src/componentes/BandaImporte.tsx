import { useId, type ReactElement } from 'react';
import { EnlaceRuta } from '../app/EnlaceRuta';
import signo from '../../../spec/assets/isotipo.svg?inline';
import css from './BandaImporte.module.css';

export function BandaImporte(p: { titulo: string; valor: string; periodo: string; enlace?: string; nota?: string | null }): ReactElement {
  const idTitulo = useId();
  const importe = <>{p.valor}{p.valor !== '—' ? <small>MXN</small> : null}</>;
  return (
    <div className={css.ancho}>
      <section className={css.banda} aria-labelledby={idTitulo}>
        <div className={css.texto}>
          <h2 id={idTitulo}>{p.titulo}</h2>
          {p.enlace ? <EnlaceRuta a={p.enlace} className={css.importe}>{importe}</EnlaceRuta> : <span className={css.importe}>{importe}</span>}
          <p>{p.periodo}{p.nota ? ` · ${p.nota}` : null}</p>
        </div>
        <img className={css.diagonales} src={signo} alt="" />
      </section>
    </div>
  );
}
