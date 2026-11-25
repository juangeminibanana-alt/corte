import { useCallback, useEffect, useRef, useState } from 'react';
import { cargarPagina, LimiteTikTok, mensajeError, type Item, type Pagina } from './servicio';

const inicial: Pagina = { items: [], cursor: null };

/** Actualiza las páginas abiertas como una sola lista, incluso si cambian sus cursores. */
export function usePagina(scope: string, ruta: string, activa: boolean, segundos: 15 | 60) {
  const [pagina, setPagina] = useState<Pagina>(inicial);
  const [ocupada, setOcupada] = useState(true);
  const [error, setError] = useState('');
  const [actualizada, setActualizada] = useState<number | null>(null);
  const [reintento, setReintento] = useState<number | null>(null);
  const espera = useRef({ hasta: 0, fallos: 0 });
  const guardada = useRef(inicial);
  const profundidad = useRef(1);
  const pendiente = useRef<AbortController | null>(null);
  const repetir = useRef(false);
  const visible = useRef(false);
  const cargar = useCallback(async (mas = false, forzar = false): Promise<void> => {
    if (!visible.current || document.visibilityState === 'hidden') return;
    if (pendiente.current) { if (forzar) repetir.current = true; return; }
    if (Date.now() < espera.current.hasta) return;
    if (mas && !guardada.current.cursor) return;
    const control = new AbortController();
    pendiente.current = control;
    setOcupada(true);
    try {
      const items = new Map<string, Item>(mas ? guardada.current.items.map(item => [item.id, item]) : []);
      const visitados = new Set<string | null>();
      let cursor = mas ? guardada.current.cursor : null;
      let paginas = 0;
      do {
        visitados.add(cursor);
        const siguiente = await cargarPagina(scope, ruta, cursor, control.signal);
        control.signal.throwIfAborted();
        siguiente.items.forEach(item => items.set(item.id, item));
        cursor = visitados.has(siguiente.cursor) ? null : siguiente.cursor;
        paginas++;
      } while (!mas && cursor && paginas < profundidad.current);
      profundidad.current = mas ? profundidad.current + 1 : paginas;
      guardada.current = { items: Array.from(items.values()), cursor };
      setPagina(guardada.current);
      setActualizada(Date.now()); setError(''); setReintento(null);
      espera.current = { hasta: 0, fallos: 0 };
    } catch (e) {
      if (!control.signal.aborted) {
        setError(mensajeError(e));
        if (e instanceof LimiteTikTok) {
          const fallos = espera.current.fallos + 1;
          const demora = Math.max(e.esperaMs, Math.min(300_000, 60_000 * 2 ** Math.min(fallos - 1, 3)));
          const hasta = Date.now() + demora;
          espera.current = { hasta, fallos }; setReintento(hasta);
        } else { setReintento(null); }
      }
    } finally {
      if (pendiente.current === control) {
        pendiente.current = null; setOcupada(false);
        if (repetir.current) { repetir.current = false; void cargar(); }
      }
    }
  }, [ruta, scope]);
  useEffect(() => {
    if (!activa) return;
    let reloj: number | undefined;
    const detener = () => {
      visible.current = false; repetir.current = false;
      window.clearInterval(reloj); pendiente.current?.abort(); pendiente.current = null;
    };
    const iniciar = () => {
      detener();
      if (document.visibilityState === 'hidden') return;
      visible.current = true;
      void cargar();
      reloj = window.setInterval(() => { void cargar(); }, segundos * 1000);
    };
    iniciar();
    document.addEventListener('visibilitychange', iniciar);
    return () => { detener(); document.removeEventListener('visibilitychange', iniciar); };
  }, [activa, cargar, segundos]);
  return { ...pagina, ocupada, error, cargar, actualizada, segundos, reintento };
}
