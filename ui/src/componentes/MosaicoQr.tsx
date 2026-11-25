/**
 * Tile del QR de emparejamiento (02 §7.19): blanco de 236, radio 20, padding 20 (zona de silencio), siempre oscuro sobre
 * blanco también en tema oscuro, módulos nítidos (image-rendering: pixelated). Al centro, la marca en un cuadrado
 * grafito de 48 (radio 13) con anillo blanco de 5 px (tapa ≈ 9 % de los módulos; la corrección H tolera ~30 %).
 * `png` es el data URI de EmparejarResponse.qr_png: no pasa por <Foto> (no es una imagen de la caché del hub).
 */
import type { ReactElement } from 'react';
import icono from '../../../spec/assets/icon.svg?inline';
import { cx } from './util/clases';
import css from './MosaicoQr.module.css';

export function MosaicoQr(p: { png: string; alt: string; className?: string }): ReactElement {
  const valido = /^data:image\/(png|svg\+xml|webp);base64,[A-Za-z0-9+/=]+$/.test(p.png);
  return (
    <figure className={cx(css.tile, p.className)}>
      {valido ? <img className={css.qr} src={p.png} alt={p.alt} draggable={false} /> : <span className={css.vacio} role="img" aria-label={p.alt} />}
      <span className={css.logo} aria-hidden="true">
        <img src={icono} className={css.marca} alt="" width={48} height={48} />
      </span>
    </figure>
  );
}
