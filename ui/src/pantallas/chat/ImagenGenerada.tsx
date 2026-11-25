import { useEffect, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { Modal } from '@/componentes';
import { registrarAtras } from '@/plataforma';
import { cargarImagenChat, type ImagenChat } from './servicio';
import css from './ImagenGenerada.module.css';

export function ImagenGenerada({ imagen, chat, scope, descripcion }: {
  imagen: ImagenChat; chat: string; scope: string; descripcion: string;
}) {
  const marco = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState(''), [fallo, setFallo] = useState(false), [intento, reintentar] = useState(0);
  const [ampliada, ampliar] = useState(false);
  const { id, mime, ancho, alto } = imagen;

  useEffect(() => {
    const cancelar = new AbortController();
    let url = '';
    let observador: IntersectionObserver | undefined;
    setSrc(''); setFallo(false);
    async function cargar() {
      observador?.disconnect();
      try {
        const archivo = await cargarImagenChat(scope, chat, { id, mime }, cancelar.signal);
        if (cancelar.signal.aborted) return;
        url = URL.createObjectURL(archivo);
        setSrc(url);
      } catch {
        if (!cancelar.signal.aborted) setFallo(true);
      }
    }
    if (marco.current && typeof IntersectionObserver === 'function') {
      observador = new IntersectionObserver(entradas => {
        if (entradas.some(e => e.isIntersecting)) void cargar();
      }, { rootMargin: '240px' });
      observador.observe(marco.current);
    } else {
      void cargar();
    }
    return () => {
      observador?.disconnect();
      cancelar.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [scope, chat, id, mime, intento]);

  useEffect(() => {
    if (ampliada) return registrarAtras(() => { ampliar(false); return true; });
    return undefined;
  }, [ampliada]);

  return <div ref={marco} className={css.marco} style={{ aspectRatio: ancho + ' / ' + alto, width: Math.min(ancho, 560, 420 * ancho / alto) }}>
    {fallo ? <div className={css.estado}><span role="status">No se pudo cargar la imagen.</span>
      <button type="button" onClick={() => reintentar(n => n + 1)}>Reintentar imagen</button></div>
      : src ? <button className={css.vista} type="button" onClick={() => ampliar(true)} aria-label={'Ampliar: ' + descripcion}>
        <img src={src} alt={descripcion} width={ancho} height={alto} onError={() => setFallo(true)} />
        <span className={css.icono}><Maximize2 size={16} aria-hidden="true" /></span>
      </button> : <div className={css.estado} role="status">Cargando imagen…</div>}
    {src && <Modal abierto={ampliada} alCerrar={() => ampliar(false)} titulo={descripcion} ancho={720} completoEnCompacta>
      <img className={css.original} src={src} alt={descripcion} width={ancho} height={alto} />
    </Modal>}
  </div>;
}
