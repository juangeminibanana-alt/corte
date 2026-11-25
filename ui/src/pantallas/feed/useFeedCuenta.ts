import { useEffect, useState } from 'react';
import { useIntegracionesCreador } from '../../nube/espacioCreador';
import { cargarFeed, type Feed } from './cuenta';

export function useFeedCuenta(): { datos: Feed; actualizar: () => void } {
  const habilitado = useIntegracionesCreador()?.metricas !== false;
  const [datos, setDatos] = useState<Feed>({ estado: 'cargando' }), [intento, setIntento] = useState(0);
  useEffect(() => {
    if (!habilitado) { setDatos({ estado: 'bloqueado' }); return; }
    let c: AbortController | null = null, tiempo = 0;
    function cancelar() { c?.abort(); c = null; window.clearTimeout(tiempo); }
    async function comprobar() {
      if (c || document.hidden) return;
      const actual = new AbortController(); c = actual; tiempo = window.setTimeout(() => actual.abort(), 18000);
      try { const d = await cargarFeed(actual.signal); if (c === actual) setDatos(d); }
      catch { if (c === actual) setDatos({ estado: 'error' }); }
      finally { if (c === actual) { c = null; clearTimeout(tiempo); } }
    }
    const volver = () => { cancelar(); setDatos({ estado: 'cargando' }); void comprobar(); };
    const sinRed = () => { cancelar(); setDatos({ estado: 'error' }); };
    volver(); const reloj = window.setInterval(() => void comprobar(), 30000);
    document.addEventListener('visibilitychange', volver); window.addEventListener('offline', sinRed); window.addEventListener('online', volver);
    return () => { cancelar(); clearInterval(reloj); document.removeEventListener('visibilitychange', volver); window.removeEventListener('offline', sinRed); window.removeEventListener('online', volver); };
  }, [habilitado, intento]);
  return { datos: habilitado ? datos : { estado: 'bloqueado' }, actualizar: () => setIntento(n => n + 1) };
}
