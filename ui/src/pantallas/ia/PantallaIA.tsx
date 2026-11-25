import { useEffect, useRef, useState } from 'react';
import { navegar, Pantalla, useRuta } from '@/app';
import { Boton, EncabezadoPantalla, Icono } from '@/componentes';
import navegacion from '../../componentes/NavegacionSeccion.module.css';
import { nuevoId } from '@/dominio';
import { NuevoRodaje } from './NuevoRodaje';
import { Prenda } from './Prenda';
import { Seguimiento } from './Seguimiento';
import { Rutina } from './Rutina';
import {
  cambiarPlan, crearPlan, cuentaIA, ErrorEstudio, errorLegible, fecha, leerPlan, listarPlanes,
  objetivos, type CambioPlan, type NuevoPlan, type PlanIA,
} from './servicio';
import css from './estudio.module.css';

const acciones: Record<string, string> = {
  crear: 'Plan creado', creado: 'Plan creado', editar: 'Guion editado', sustituir: 'Prenda sustituida',
  aprobar: 'Plan aprobado', grabada: 'Prenda marcada como grabada', publicar: 'Publicación vinculada', programar: 'Video programado',
};
const mensajes: Record<CambioPlan['accion'], string> = {
  editar: 'Guion guardado.', sustituir: 'Prenda sustituida.', aprobar: 'Plan aprobado. Ya puedes preparar tus publicaciones.', grabada: 'Prenda marcada como grabada.',
};
function registrar(planes: PlanIA[], plan: PlanIA): PlanIA[] {
  return [plan, ...planes.filter(p => p.id !== plan.id)].sort((a, b) => b.creado_at - a.creado_at || b.id.localeCompare(a.id, 'en'));
}

function Estudio({ producto }: { producto: string }) {
  const [scope, setScope] = useState(''), [planes, setPlanes] = useState<PlanIA[]>([]), [siguiente, setSiguiente] = useState<string | null>(null);
  const [productoNuevo, elegirProducto] = useState(producto);
  const [id, setId] = useState(''), [vista, setVista] = useState<'plan' | 'crear' | 'historial'>('crear');
  const [cargando, setCargando] = useState(true), [ocupado, setOcupado] = useState(false), [intento, setIntento] = useState(0);
  const [error, setError] = useState(''), [aviso, setAviso] = useState('');
  const bloqueo = useRef(false), solicitud = useRef<{ firma: string; id: string } | null>(null);
  const cuentaCargada = useRef('');
  const plan = planes.find(p => p.id === id);
  function cuentaVigente() { return cuentaCargada.current === scope; }
  useEffect(() => {
    let actual = true;
    if (!cuentaCargada.current) setCargando(true);
    void (async () => {
      try {
        const cuenta = await cuentaIA();
        if (!actual || cuentaCargada.current === cuenta) return;
        cuentaCargada.current = ''; setScope(''); setCargando(true); setError('');
        const lista = await listarPlanes(cuenta);
        if (!actual) return;
        cuentaCargada.current = cuenta; setScope(cuenta); setPlanes(lista.planes); setSiguiente(lista.siguiente);
        const primero = lista.planes[0]; setId(primero?.id ?? ''); setVista(primero && !producto ? 'plan' : 'crear');
      } catch (e) { if (actual) { cuentaCargada.current = ''; setScope(''); setPlanes([]); setId(''); setError(errorLegible(e)); } }
      finally { if (actual) setCargando(false); }
    })();
    return () => { actual = false; };
  }, [producto, intento]);

  function empezar() {
    if (bloqueo.current) return false;
    bloqueo.current = true; setOcupado(true); setError(''); setAviso(''); return true;
  }
  function terminar() { bloqueo.current = false; setOcupado(false); }
  function numeroSolicitud(firma: string) {
    if (solicitud.current?.firma !== firma) solicitud.current = { firma, id: nuevoId() };
    return solicitud.current.id;
  }
  function aparecer(p: PlanIA) { setPlanes(prev => registrar(prev, p)); setId(p.id); setVista('plan'); }
  async function crear(datos: NuevoPlan) {
    if (!scope || !empezar()) return;
    try {
      const p = await crearPlan(scope, numeroSolicitud(JSON.stringify(datos)), datos);
      if (cuentaVigente()) { aparecer(p); solicitud.current = null; setAviso('Plan guardado en Mis planes.'); }
    } catch (e) { if (cuentaVigente()) setError(errorLegible(e)); }
    finally { terminar(); }
  }
  async function cambiar(cambio: CambioPlan) {
    if (!scope || !plan || !empezar()) return false;
    try {
      const p = await cambiarPlan(scope, plan, numeroSolicitud(JSON.stringify([plan.id, plan.revision, cambio])), cambio);
      if (cuentaVigente()) { aparecer(p); solicitud.current = null; setAviso(mensajes[cambio.accion]); }
      return true;
    } catch (e) {
      if (e instanceof ErrorEstudio && e.estado === 409) {
        try {
          const vigente = await leerPlan(scope, plan.id);
          if (cuentaVigente()) { aparecer(vigente); setError('El plan cambió en otro dispositivo. Revisa la versión actual antes de guardar de nuevo.'); }
        } catch (fallo) { if (cuentaVigente()) setError(errorLegible(fallo)); }
      } else if (cuentaVigente()) setError(errorLegible(e));
      return false;
    } finally { terminar(); }
  }
  async function abrir(idPlan: string) {
    if (!scope || !empezar()) return;
    try { const p = await leerPlan(scope, idPlan); if (cuentaVigente()) aparecer(p); }
    catch (e) { if (cuentaVigente()) setError(errorLegible(e)); }
    finally { terminar(); }
  }
  async function masPlanes() {
    if (!scope || !siguiente || !empezar()) return;
    try {
      const pagina = await listarPlanes(scope, siguiente);
      if (cuentaVigente()) { setPlanes(prev => pagina.planes.reduce(registrar, prev)); setSiguiente(pagina.siguiente); }
    } catch (e) { if (cuentaVigente()) setError(errorLegible(e)); }
    finally { terminar(); }
  }
  function ir(destino: typeof vista) { if (!ocupado) { setVista(destino); setAviso(''); setError(''); } }
  return <Pantalla titulo="Estudio IA" lista={!cargando} className={css.pagina!}>
    <EncabezadoPantalla titulo="Estudio IA" contexto="Planes de grabación, guiones y resultados de tus videos con producto." acciones={<>
      <Boton icono="MessageCircle" deshabilitado={ocupado} alPulsar={() => navegar('/chat')}>Abrir Chat IA</Boton>
      {scope && vista !== 'crear' && <Boton variante="primario" icono="Plus" deshabilitado={ocupado} alPulsar={() => { elegirProducto(producto); ir('crear'); }}>Nuevo plan</Boton>}
    </>} />
    {scope && <nav aria-label="Vistas de Estudio IA" className={navegacion.barra}>
      <button type="button" aria-current={vista !== 'historial' ? 'page' : undefined} disabled={ocupado} onClick={() => ir(plan ? 'plan' : 'crear')}><Icono nombre="Clapperboard" tamano={18} />Plan de grabación</button>
      <button type="button" aria-current={vista === 'historial' ? 'page' : undefined} disabled={ocupado} onClick={() => ir('historial')}><Icono nombre="History" tamano={18} />Mis planes</button>
    </nav>}
    {cargando && <p className={css.aviso} role="status">Abriendo tu estudio…</p>}
    {error && <div className={css.error} role="alert"><Icono nombre="CircleAlert" tamano={18} /><span>{error}</span>
      {!scope && !cargando && <Boton alPulsar={() => setIntento(n => n + 1)}>Reintentar</Boton>}</div>}
    {aviso && <p className={css.aviso} role="status"><Icono nombre="Check" tamano={16} />{aviso}</p>}
    {scope && !cargando && vista === 'crear' && <NuevoRodaje producto={productoNuevo} creando={ocupado} generar={datos => void crear(datos)} volver={plan ? () => ir('plan') : undefined} />}
    {scope && vista === 'historial' && <section className={css.historial}><h2>Mis planes</h2>
      {planes.length ? <><ul>{planes.map(p => <li key={p.id}><button type="button" disabled={ocupado} onClick={() => void abrir(p.id)}>
        <span><strong>{objetivos[p.objetivo]}</strong><small>{fecha(p.creado_at)} · {p.minutos} min · {p.propuestas.length} {p.propuestas.length === 1 ? 'prenda' : 'prendas'}</small></span>
        <span className={css.estado}>{p.estado === 'aprobado' ? 'Aprobado' : 'Borrador'}</span><Icono nombre="ChevronRight" tamano={18} /></button></li>)}</ul>
        {siguiente && <Boton cargando={ocupado} alPulsar={() => void masPlanes()}>Ver planes anteriores</Boton>}</> :
        <p>Tu primer plan aparecerá aquí cuando lo generes.</p>}</section>}
    {scope && vista === 'plan' && plan && <section className={css.plan} key={plan.id}>
      <div className={css.cabeceraPlan}><span className={css.estado}>{plan.estado === 'aprobado' ? 'Plan aprobado' : 'Borrador'}</span>
        <h2>{objetivos[plan.objetivo]}</h2><p>{fecha(plan.creado_at)} · {plan.minutos} min · {plan.propuestas.length} {plan.propuestas.length === 1 ? 'prenda' : 'prendas'}</p></div>
      {plan.propuestas.length === 0 ? <div className={css.vacio}><Icono nombre="Shirt" tamano={24} /><h3>Sin prendas para este plan</h3>
        <p>Revisa tus muestras y productos sincronizados o genera un plan con otro objetivo.</p><a href="#/productos" className={css.enlace}>Ver mis productos</a></div> :
        <div className={css.columnas}><div className={css.seleccion}><h2>Selección para grabar</h2>{plan.propuestas.map(prenda =>
          <Prenda key={prenda.producto_id} prenda={prenda} plan={plan} ocupado={ocupado} aviso={error} limpiarAviso={() => { setError(''); setAviso(''); }} guardar={cambiar} />)}</div>
          <aside className={css.resumen} aria-label="Resumen del plan"><h3>Tu sesión</h3>
            <dl><div><dt>Tiempo disponible</dt><dd>{plan.minutos} min</dd></div><div><dt>Prendas grabadas</dt><dd>{plan.propuestas.filter(p => p.grabada).length} de {plan.propuestas.length}</dd></div>
              <div><dt>Actividad analizada</dt><dd>{plan.periodo_dias} días</dd></div></dl>
            <p className={css.nota}>{plan.motor === 'gemini' ? 'Guiones redactados con Gemini a partir de tus productos.' : 'Selección por datos de tu cuenta y guiones base de CUTGC.'}</p>
            {plan.estado === 'borrador' && <><p>Al aprobar las prendas y sus guiones, podrás elegir los archivos y programar la publicación de cada video.</p>
              <Boton variante="primario" icono="Check" tamano="lg" deshabilitado={ocupado} alPulsar={() => void cambiar({ accion: 'aprobar' })}>Aprobar plan</Boton></>}
            {plan.historial.length > 0 && <details className={css.actividad}><summary>Actividad del plan</summary><ol>{[...plan.historial].reverse().map((h, i) =>
              <li key={i}><span>{acciones[h.accion] ?? h.accion}</span><small>{fecha(h.fecha)}</small></li>)}</ol></details>}
          </aside></div>}
      {plan.estado === 'aprobado' && <Seguimiento plan={plan} scope={scope} probar={idProducto => { elegirProducto(idProducto); ir('crear'); }} />}
    </section>}
    {scope && !cargando && <Rutina key={scope} scope={scope} abrirPlan={idPlan => void abrir(idPlan)} />}
  </Pantalla>;
}

export function PantallaIA() {
  const { consulta } = useRuta();
  const id = consulta.get('producto') ?? '';
  const producto = /^\d{1,25}$/.test(id) ? id : '';
  return <Estudio key={producto} producto={producto} />;
}
