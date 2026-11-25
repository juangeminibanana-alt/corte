import { useEffect, useState } from 'react';
import { EnlaceOriginal } from '../componentes/EnlaceOriginal';
import { Icono } from '../componentes/Icono';
import { avisarInterfazLista, registrarAtras } from '../plataforma';
import { atras } from '../app/navegacion';
import { Firma } from '../raiz/Logo';
import { VideoLocal } from './VideoLocal';
import { identificarPublicacion } from './publicacion';
import css from './sala.module.css';

export function SalaVideo({ soloPublico }: { soloPublico: boolean }) {
  const [enlace, setEnlace] = useState('');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [error, setError] = useState(false);
  const publicacion = identificarPublicacion(enlace);
  useEffect(() => {
    const titulo = document.title;
    document.title = 'Ver un video · CUTGC';
    avisarInterfazLista();
    const quitar = registrarAtras(() => {
      if (soloPublico) return false;
      atras();
      return true;
    });
    return () => { quitar(); document.title = titulo; };
  }, [soloPublico]);
  return <main className={css.sala}>
    <header><Firma alto={24} /><a href={soloPublico ? '/' : '#/inicio'}>{soloPublico ? 'Estudio privado' : 'Ir a mi estudio'} <Icono nombre="ArrowRight" tamano={16} /></a></header>
    <div className={css.cuerpo}>
      <h1>Ver un video</h1>
      <section><h2>Publicación de TikTok</h2>
        <label htmlFor="publicacion-url">Enlace de la publicación</label>
        <input id="publicacion-url" type="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
          value={enlace} placeholder="https://www.tiktok.com/@cuenta/video/…" aria-describedby="ayuda-enlace" aria-invalid={error && !publicacion}
          onChange={e => { setEnlace(e.target.value); setError(false); }} onBlur={() => setError(!!enlace && !publicacion)} />
        <p id="ayuda-enlace">Copia la dirección de la publicación abierta en TikTok. Si recibiste un enlace corto, ábrelo primero en tu navegador.</p>
        {error && !publicacion && <p role="alert">Pega un enlace de tiktok.com que termine con el número del video.</p>}
        {publicacion && <EnlaceOriginal key={publicacion.id} id={publicacion.id} enlace={publicacion.url} className={css.accion} />}
        {!publicacion && <button type="button" className={css.accion} disabled>Ver original en TikTok</button>}
      </section>
      <section><h2>Archivo del dispositivo</h2>
        <p>El archivo se reproduce en este dispositivo y permanece aquí.</p>
        <label className={css.elegir}><Icono nombre="Clapperboard" tamano={18} />{archivo ? 'Elegir otro video' : 'Elegir video'}
          <input type="file" accept="video/*,.mp4,.webm,.mov,.m4v" onChange={e => { const file = e.target.files?.[0]; if (file) setArchivo(file); e.target.value = ''; }} /></label>
        {archivo && <><h3>{archivo.name}</h3><VideoLocal archivo={archivo} className={css.video} /></>}
      </section>
    </div>
  </main>;
}
