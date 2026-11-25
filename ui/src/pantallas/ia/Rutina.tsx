import { useEffect, useRef, useState } from 'react';
import { Boton, Icono } from '@/componentes';
import { Preferencias } from './NuevoRodaje';
import { ErrorEstudio, errorLegible, guardarRutina, leerRutina, objetivos, type RutinaIA } from './servicio';
import css from './estudio.module.css';

export function Rutina({ scope, abrirPlan }: { scope: string; abrirPlan: (id: string) => void }) {
  const [abierta, abrir] = useState(false), [intento, setIntento] = useState(0);
  const [guardada, guardar] = useState<RutinaIA | null>(null), [form, editar] = useState<RutinaIA | null>(null);
  const [ocupado, setOcupado] = useState(false), [error, setError] = useState(''), [confirmacion, setConfirmacion] = useState('');
  const enCurso = useRef(false), cargada = useRef(false);
  useEffect(() => {
    if (cargada.current) return;
    let vivo = true; setError('');
    void leerRutina(scope).then(r => { if (vivo) { cargada.current = true; guardar(r); editar(r); } })
      .catch(e => { if (vivo) setError(errorLegible(e)); });
    return () => { vivo = false; };
  }, [scope, intento]);
  function modificar(cambios: Partial<RutinaIA>) {
    editar(prev => prev && { ...prev, ...cambios }); setConfirmacion('');
  }
  async function confirmar() {
    if (!form || !guardada || enCurso.current) return;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.hora_local)) { setError('Elige una hora de preparación válida.'); return; }
    enCurso.current = true; setOcupado(true); setError(''); setConfirmacion('');
    try {
      const { activa, hora_local, minutos, cantidad, objetivo, revision } = form;
      const r = await guardarRutina(scope, { activa, hora_local, minutos, cantidad, objetivo, revision });
      guardar(r); editar(r);
      setConfirmacion(r.activa ? 'Rutina guardada. Tu borrador se preparará cada día a las ' + r.hora_local + ', hora de Ciudad de México.' : 'Rutina guardada. La preparación diaria está desactivada.');
    } catch (e) {
      if (e instanceof ErrorEstudio && e.estado === 409) {
        try {
          const vigente = await leerRutina(scope); guardar(vigente); editar(vigente);
          setError('Otro dispositivo actualizó la rutina. Revisa su configuración actual antes de cambiarla.');
        } catch (fallo) { setError(errorLegible(fallo)); }
      } else setError(errorLegible(e));
    } finally { enCurso.current = false; setOcupado(false); }
  }
  return <section className={css.rutina} aria-label="Plan diario">
    <button type="button" className={css.abrirRutina} aria-expanded={abierta} aria-controls="ia-opciones-rutina" onClick={() => abrir(!abierta)}>
      <Icono nombre="CalendarClock" tamano={20} /><span><strong>Plan diario automático</strong>
      {guardada && <small>{guardada.activa ? 'Todos los días a las ' + guardada.hora_local + ' · Ciudad de México' : 'Desactivado'}</small>}</span>
      <Icono nombre="ChevronDown" tamano={16} /></button>
    <div id="ia-opciones-rutina" hidden={!abierta}>
      {error && <p className={css.error} role="alert">{error}</p>}
      {!form ? (error ? <Boton alPulsar={() => setIntento(n => n + 1)}>Reintentar carga de rutina</Boton> : <p role="status">Consultando la rutina…</p>) :
        <form className={css.configuracion} aria-label="Configurar plan diario" onSubmit={e => { e.preventDefault(); void confirmar(); }}>
          <label className={css.casilla}><input type="checkbox" checked={form.activa} disabled={ocupado} onChange={e => modificar({ activa: e.target.checked })} /> Preparar un borrador cada día</label>
          <p className={css.nota}>CUTGC guardará el plan en Mis planes, incluso con la app cerrada. Tú eliges qué grabar y cuándo publicarlo. La redacción con Gemini usa Google Cloud.</p>
          {form.activa && <><label>Hora de preparación <span className={css.nota}>Ciudad de México</span>
            <input type="time" required value={form.hora_local} disabled={ocupado} onChange={e => modificar({ hora_local: e.target.value })} /></label>
            <Preferencias {...form} bloqueado={ocupado} cambiar={modificar} /></>}
          <div className={css.acciones}><Boton tipo="submit" variante="primario" cargando={ocupado} deshabilitado={JSON.stringify(form) === JSON.stringify(guardada)}>Guardar rutina</Boton>
            {guardada?.ultimo_plan_id && <Boton deshabilitado={ocupado} alPulsar={() => abrirPlan(guardada.ultimo_plan_id!)}>Abrir último plan diario</Boton>}</div>
          {guardada?.activa && <p className={css.nota}>Configuración guardada · {objetivos[guardada.objetivo]} · {guardada.minutos} min · hasta {guardada.cantidad} {guardada.cantidad === 1 ? 'prenda' : 'prendas'}.</p>}
          {confirmacion && <p role="status" className={css.aviso}>{confirmacion}</p>}
        </form>}
    </div>
  </section>;
}
