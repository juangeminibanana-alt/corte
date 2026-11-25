import { useState } from 'react';
import { Boton, Icono } from '@/componentes';
import { objetivos, type NuevoPlan, type Objetivo } from './servicio';
import signo from '../../../../spec/assets/isotipo.svg?inline';
import css from './estudio.module.css';

export function Preferencias({ minutos, cantidad, objetivo, bloqueado, cambiar }: {
  minutos: number; cantidad: number; objetivo: Objetivo; bloqueado: boolean; cambiar: (valores: Partial<Pick<NuevoPlan, 'minutos' | 'cantidad' | 'objetivo'>>) => void;
}) {
  const duraciones = [...new Set([15, 30, 45, 60, 90, 120, 180, 240, minutos])].sort((a, b) => a - b);
  return <>
    <div className={css.dosCampos}>
      <label>Tiempo disponible<select value={minutos} disabled={bloqueado} onChange={e => cambiar({ minutos: Number(e.target.value) })}>
        {duraciones.map(n => <option key={n} value={n}>{n} minutos</option>)}
      </select></label>
      <label>Máximo de prendas<select value={cantidad} disabled={bloqueado} onChange={e => cambiar({ cantidad: Number(e.target.value) })}>
        {[1, 2, 3].map(n => <option key={n} value={n}>{n} {n === 1 ? 'prenda' : 'prendas'}</option>)}
      </select></label>
    </div>
    <label>Objetivo de la sesión<select value={objetivo} disabled={bloqueado} onChange={e => cambiar({ objetivo: e.target.value as Objetivo })}>
      {Object.entries(objetivos).map(([valor, texto]) => <option key={valor} value={valor}>{texto}</option>)}
    </select></label>
  </>;
}

export function NuevoRodaje({ producto, creando, generar, volver }: {
  producto: string; creando: boolean; generar: (datos: NuevoPlan) => void; volver?: (() => void) | undefined;
}) {
  const [preferencias, configurar] = useState<NuevoPlan>({ minutos: 60, objetivo: 'equilibrado', cantidad: 3 });
  const [enfoque, cambiarEnfoque] = useState('');
  return <section className={css.compositor} aria-labelledby="ia-nuevo">
    <div className={css.portada}>
      <img className={css.marca} src={signo} alt="" />
      <div className={css.portadaTexto}><Icono nombre="Clapperboard" tamano={24} />
        <h2 id="ia-nuevo">¿Qué vas a<br /> grabar hoy?</h2>
        <p>Elige cuánto tiempo tienes. CUTGC cruza tus ventas y muestras para proponerte prendas con un guion listo para editar.</p>
      </div>
    </div>
    <form className={css.configuracion} onSubmit={event => {
      event.preventDefault();
      if (!creando) generar({ ...preferencias, ...(producto ? { producto_id: producto } : {}), ...(enfoque.trim() ? { enfoque: enfoque.trim() } : {}) });
    }}>
      <h3>Prepara tu sesión</h3>
      {producto && <p className={css.contexto}><Icono nombre="Shirt" tamano={16} /> Incluir la prenda seleccionada</p>}
      <Preferencias {...preferencias} bloqueado={creando} cambiar={v => configurar(actual => ({ ...actual, ...v }))} />
      <label>¿Cómo quieres grabarlo? <span className={css.opcional}>Opcional</span>
        <textarea rows={2} maxLength={280} disabled={creando} placeholder="Quiero comparar cómo se ve puesta, con tres tomas sin mostrar mi cara" value={enfoque} onChange={e => cambiarEnfoque(e.target.value)} /></label>
      <p className={css.nota}>Al generar, Gemini puede usar los nombres de tus productos y tu indicación para redactar los guiones en Google Cloud.</p>
      <div className={css.acciones}><Boton tipo="submit" variante="primario" tamano="lg" icono="Sparkles" cargando={creando}>{creando ? 'Preparando plan…' : 'Generar mi plan'}</Boton>
        {volver && <Boton variante="fantasma" deshabilitado={creando} alPulsar={volver}>Volver a mi plan</Boton>}</div>
    </form>
  </section>;
}
