import { useEffect, useRef, useState } from 'react';
import { Boton } from '@/componentes';
import { fetchCorte } from '../../../nube/servicio';
import { espacioVerificado } from '../../../nube/entorno';
import css from './Agenda.module.css';

const ruta = '/api/plan/vitrina';

export function ActivarPlanVitrina({ alActualizar }: { alActualizar: () => void }) {
  const [activa, setActiva] = useState<boolean | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [resultado, setResultado] = useState('');
  const [error, setError] = useState('');
  const enviando = useRef(false);
  const lectura = useRef<AbortController | null>(null);
  useEffect(() => {
    const c = new AbortController();
    lectura.current = c;
    void fetchCorte(ruta, { signal: c.signal, credentials: 'same-origin', cache: 'no-store' }).then(async r => {
      if (!r.ok) return;
      const d = await r.json();
      if (!c.signal.aborted && !enviando.current && typeof d?.activa === 'boolean') setActiva(d.activa);
    }).catch(() => {});
    return () => c.abort();
  }, []);

  async function programar() {
    if (enviando.current) return;
    enviando.current = true;
    lectura.current?.abort();
    setOcupado(true); setError(''); setResultado('');
    try {
      const scope = espacioVerificado();
      const r = await fetchCorte(ruta, { method: 'POST', credentials: 'same-origin',
        headers: { 'X-CH-Hub': '1', 'Content-Type': 'application/json', ...(scope ? { 'X-Corte-Cache-Scope': scope } : {}) }, body: '{}' });
      const d = await r.json().catch(() => null);
      if (!r.ok || d?.activa !== true || ![d.total, d.creados, d.agendados, d.conservados].every(n => Number.isInteger(n) && n >= 0)) {
        throw new Error(typeof d?.error?.mensaje === 'string' ? d.error.mensaje : 'No pudimos programar tu vitrina. Revisa la conexión y vuelve a intentarlo.');
      }
      setActiva(true);
      setResultado(d.total === 0 ? 'Tu vitrina está vacía. Los próximos productos se programarán al sincronizar.' :
        `${d.total} artículos en la vitrina · ${d.creados + d.agendados} con nueva fecha · ${d.conservados} con plan conservado.`);
      alActualizar();
    } catch (e) {
      setError(e instanceof Error && e.message && !(e instanceof TypeError) ? e.message : 'No pudimos conectar con CUTGC. Vuelve a intentarlo.');
    } finally { enviando.current = false; setOcupado(false); }
  }

  return <section className={css.planVitrina} aria-label="Videos de vitrina">
    <div><h2>Videos de vitrina</h2><p>{activa ? 'Los artículos nuevos reciben una fecha al sincronizar tu vitrina.' :
      'Programa tus productos en los días de grabación disponibles. Se respetan las fechas que ya elegiste.'}</p></div>
    <Boton variante="secundario" icono="CalendarDays" deshabilitado={ocupado} alPulsar={() => void programar()}>
      {ocupado ? 'Programando…' : activa ? 'Actualizar plan de vitrina' : 'Programar videos de vitrina'}</Boton>
    {resultado && <p role="status">{resultado}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
