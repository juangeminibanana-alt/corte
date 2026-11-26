import { useEffect, useState } from 'react';
import { Modal } from '@/componentes';
import { registrarAtras } from '@/plataforma';
import css from './comunidad.module.css';

export function FotoComentario({ url, autor }: { url: string; autor: string }) {
  const [abierta, abrir] = useState(false);
  const [fallida, fallo] = useState('');
  const descripcion = 'Foto de ' + autor;
  useEffect(() => {
    if (abierta) return registrarAtras(() => { abrir(false); return true; });
    return undefined;
  }, [abierta]);
  if (fallida === url) return <div><span>No se pudo cargar la foto.</span>{' '}
    <button type="button" className={css.enlace} onClick={() => fallo('')}>Reintentar foto</button></div>;
  return <>
    <button className={css.fotoComentario} type="button" onClick={() => abrir(true)} aria-label={'Ampliar foto de ' + autor}>
      <img loading="lazy" referrerPolicy="no-referrer" src={url} alt={descripcion} onError={() => fallo(url)} />
    </button>
    <Modal abierto={abierta} alCerrar={() => abrir(false)} titulo={descripcion} ancho={720} completoEnCompacta>
      <img className={css.fotoAmpliada} src={url} alt={descripcion} referrerPolicy="no-referrer" />
    </Modal>
  </>;
}
