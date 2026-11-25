import { useEffect, useRef, useState } from 'react';
import { Boton, Modal } from '@/componentes';
import { BASE, pedir } from './servicio';
import css from './publicar.module.css';

const estados: Record<string, string> = { programada: 'Programada', enviando: 'Enviando a TikTok', aceptada: 'Aceptada por TikTok', cancelada: 'Cancelada', fallida: 'Fallida', por_verificar: 'Revisar en TikTok' };
const estadosVideo: Record<string, string> = { procesando: 'En proceso', publicada: 'Publicada', fallida: 'TikTok no pudo publicarla' };
interface Cita { id: string; titulo_ancla: string; estado: string; programada_at: number; video_id?: string; mensaje?: string }
function esCita(v: unknown): v is Cita {
  return typeof v === 'object' && v !== null && 'id' in v && typeof v.id === 'string' && 'estado' in v && typeof v.estado === 'string' && 'programada_at' in v && typeof v.programada_at === 'number' && 'titulo_ancla' in v && typeof v.titulo_ancla === 'string';
}
export const mensajeError = (e: unknown) => e instanceof Error ? e.message : 'No se pudo contactar con CUTGC.';

export function EstadoVideo({ id, scope }: { id: string; scope: string }) {
  const [mensaje, setMensaje] = useState('');
  const [ocupado, setOcupado] = useState(false);
  async function consultar() {
    setOcupado(true);
    try {
      const datos = await pedir(BASE + '/' + encodeURIComponent(id) + '/estado', scope);
      setMensaje(estadosVideo[String(datos.estado)] ?? 'TikTok aún no confirmó el estado.');
    } catch (e) { setMensaje(mensajeError(e)); } finally { setOcupado(false); }
  }
  return <div className={css.acciones}><Boton cargando={ocupado} alPulsar={() => void consultar()}>Consultar estado en TikTok</Boton><span role="status">{mensaje}</span></div>;
}

export function Agenda({ scope, version }: { scope: string; version: number }) {
  const [recarga, setRecarga] = useState(0);
  const [items, setItems] = useState<Cita[] | null>(null);
  const [error, setError] = useState('');
  const [cancelando, setCancelando] = useState<Cita | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const enCurso = useRef(false);
  useEffect(() => {
    let actual = true;
    setError('');
    void pedir(BASE + '/agenda', scope).then(d => {
      if (!Array.isArray(d.items) || !d.items.every(esCita)) throw new Error('CUTGC no pudo leer la agenda.');
      if (actual) setItems(d.items);
    }).catch(e => { if (actual) setError(mensajeError(e)); });
    return () => { actual = false; };
  }, [scope, version, recarga]);
  async function cancelar() {
    if (!cancelando || enCurso.current) return;
    enCurso.current = true;
    setOcupado(true);
    try {
      const r = await pedir(BASE + '/agenda/' + encodeURIComponent(cancelando.id) + '/cancelar', scope, {});
      if (r.id !== cancelando.id || r.estado !== 'cancelada') throw new Error('CUTGC no confirmó la cancelación. Actualiza la agenda antes de intentarlo de nuevo.');
      setRecarga(n => n + 1);
    } catch (e) { setError(mensajeError(e)); }
    finally { enCurso.current = false; setOcupado(false); setCancelando(null); }
  }
  return <section className={css.agenda} aria-label="Agenda de publicación">
    <div className={css.acciones}><h2>Agenda de publicación</h2><Boton icono="RefreshCw" alPulsar={() => setRecarga(n => n + 1)}>Actualizar agenda</Boton></div>
    {error && <p role="alert">{error}</p>}
    {!error && items === null && <p role="status">Cargando agenda…</p>}
    {items?.length === 0 && <p>Todavía no tienes videos programados.</p>}
    <ul>{items?.map(item => <li key={item.id}>
      <strong>{item.titulo_ancla}</strong>
      <span>{new Date(item.programada_at * 1000).toLocaleString('es-MX')} · {estados[item.estado] ?? item.estado}</span>
      {item.mensaje && <span>{item.mensaje}</span>}
      {item.estado === 'programada' && <Boton alPulsar={() => setCancelando(item)}>Cancelar programación</Boton>}
      {item.estado === 'aceptada' && item.video_id && <EstadoVideo id={item.video_id} scope={scope} />}
    </li>)}</ul>
    <Modal abierto={!!cancelando} titulo="¿Cancelar la programación?" alCerrar={() => { if (!ocupado) setCancelando(null); }}
      pie={<><Boton deshabilitado={ocupado} alPulsar={() => setCancelando(null)}>Volver</Boton><Boton variante="peligro" cargando={ocupado} alPulsar={() => void cancelar()}>Cancelar programación</Boton></>}>
      <p>{cancelando?.titulo_ancla}</p>
    </Modal>
  </section>;
}
