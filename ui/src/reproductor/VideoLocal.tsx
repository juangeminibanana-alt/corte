import { useEffect, useRef, useState } from 'react';

/** El archivo elegido permanece en el dispositivo hasta confirmar el envío. */
export function VideoLocal({ archivo, pausar = false, className }: { archivo: File; pausar?: boolean; className?: string | undefined }) {
  const reproductor = useRef<HTMLVideoElement>(null);
  const [fallo, setFallo] = useState(false);
  useEffect(() => {
    const video = reproductor.current;
    if (!video) return;
    setFallo(false);
    let url: string;
    try {
      url = URL.createObjectURL(archivo);
    } catch {
      setFallo(true);
      return;
    }
    video.src = url;
    return () => {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [archivo]);
  useEffect(() => { if (pausar) reproductor.current?.pause(); }, [pausar]);
  return <div className={className}>
    <video ref={reproductor} controls playsInline preload="metadata" hidden={fallo}
      aria-label="Vista previa del video seleccionado" onError={() => setFallo(true)} />
    {fallo && <p role="status">Este dispositivo no pudo reproducir la vista previa de {archivo.name}. Puedes elegir otro archivo.</p>}
  </div>;
}
