import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Boton } from '@/componentes';
import { esNube } from '../../nube/entorno';
import { cargarEstado, mensajeError, type Estado } from './servicio';

/** Una cuenta nueva desmonta listas, formularios y operaciones de la anterior. */
export function EstadoCuenta({ children, conservarAlVolver = false }: {
  children: (scope: string, estado: Estado, comprobar: () => void) => ReactNode;
  conservarAlVolver?: boolean;
}) {
  const [actual, setActual] = useState<Awaited<ReturnType<typeof cargarEstado>> | null>(null);
  const [error, setError] = useState('');
  const lectura = useRef<AbortController | null>(null);
  const limpiar = useCallback(() => {
    lectura.current?.abort(); setActual(null); setError('');
  }, []);
  const comprobar = useCallback((conservar = false) => {
    if (conservar) { lectura.current?.abort(); setError(''); }
    else limpiar();
    if (!esNube()) return;
    const control = new AbortController();
    lectura.current = control;
    void cargarEstado(control.signal).then(datos => {
      if (!control.signal.aborted) setActual(datos);
    }).catch(e => { if (!control.signal.aborted) { setActual(null); setError(mensajeError(e)); } });
  }, [limpiar]);
  useEffect(() => {
    comprobar();
    const visible = () => {
      if (document.visibilityState === 'hidden') { if (!conservarAlVolver) limpiar(); }
      else comprobar(conservarAlVolver);
    };
    const cambioCuenta = () => comprobar();
    const restaurar = (e: PageTransitionEvent) => { if (e.persisted) comprobar(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pagehide', limpiar);
    window.addEventListener('pageshow', restaurar);
    window.addEventListener('cutgc:comunidad-cuenta', cambioCuenta);
    window.addEventListener('corte:sesion-cerrada', limpiar);
    return () => {
      lectura.current?.abort();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', limpiar);
      window.removeEventListener('pageshow', restaurar);
      window.removeEventListener('cutgc:comunidad-cuenta', cambioCuenta);
      window.removeEventListener('corte:sesion-cerrada', limpiar);
    };
  }, [limpiar, comprobar, conservarAlVolver]);
  if (!esNube()) return <p>Abre tu espacio en línea de CUTGC para acceder a los comentarios y mensajes.</p>;
  if (error) return <div><p role="alert">{error}</p><Boton alPulsar={() => comprobar()}>Comprobar acceso</Boton></div>;
  if (!actual) return <p role="status">Comprobando permisos…</p>;
  return <div key={actual.scope}>{children(actual.scope, actual.estado, () => comprobar())}</div>;
}
