import { useEffect, type ReactElement, type ReactNode } from 'react';
import { avisarInterfazLista, avisarTemaNativo, infoPlataforma } from '@/plataforma';
import { Firma } from '../raiz/Logo';
import css from './AccesoNube.module.css';

export function PortadaAcceso({ children, principal = false, mostrarVisor = principal }: { children: ReactNode; principal?: boolean; mostrarVisor?: boolean }): ReactElement {
  useEffect(() => {
    if (infoPlataforma().plataforma === 'android') avisarTemaNativo('oscuro');
    avisarInterfazLista();
  }, []);
  return (
    <main className={css.fondo} data-portada={principal ? 'acceso' : 'estado'}>
      <header className={css.escena}>
        <img className={css.foto} src="/estudio/portada.webp" alt="" fetchPriority="high" />
        <div className={css.marca}><Firma alto={34} sobreOscuro /></div>
      </header>
      <div className={css.contenido}><div className={css.grupoEntrada}>
        {children}
        {mostrarVisor && <a className={css.enlaceVisor} href="#/ver-video">Ver un video sin iniciar sesión</a>}
      </div></div>
    </main>
  );
}
