import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageSquare } from 'lucide-react';
import { Boton, BotonIcono } from '@/componentes';
import { registrarAtras } from '@/plataforma';
import { usePlataforma } from '../../app/entornoUi';
import { useAtraparFoco } from '../../componentes/util/foco';
import { useCapa } from '../../componentes/util/capas';
import { listarChats, mensajeFallo, type ProveedorChat, type ResumenChat } from './servicio';
import css from './Historial.module.css';

const fechaCorta = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'America/Mexico_City' });
export function Historial({ scope, activo, abrir, nuevo, cerrar, proveedor }: {
  scope: string; activo: string; abrir: (id: string) => void; nuevo: () => void; cerrar: () => void; proveedor: ProveedorChat | undefined;
}) {
  const panel = useRef<HTMLElement>(null);
  const plataforma = usePlataforma();
  useCapa(true, true, cerrar);
  useAtraparFoco(panel, true);
  useEffect(() => {
    if (plataforma === 'android') return registrarAtras(() => { cerrar(); return true; });
    return undefined;
  }, [plataforma, cerrar]);
  const [chats, setChats] = useState<ResumenChat[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState(''), [cargando, setCargando] = useState(true), [intento, setIntento] = useState(0);
  const vivo = useRef(false);
  useEffect(() => {
    vivo.current = true; let actual = true;
    if (!scope) { setCargando(false); setChats([]); setError('Conecta CUTGC para consultar tus conversaciones.'); return; }
    setCargando(true); setError('');
    void listarChats(scope).then(p => { if (actual) { setChats(p.conversaciones); setCursor(p.siguiente); } })
      .catch(e => { if (actual) setError(mensajeFallo(e)); }).finally(() => { if (actual) setCargando(false); });
    return () => { actual = false; vivo.current = false; };
  }, [scope, intento]);
  async function mas() {
    if (!cursor || cargando) return;
    setCargando(true); setError('');
    try { const p = await listarChats(scope, cursor); if (vivo.current) { setChats(ant => [...new Map([...ant, ...p.conversaciones].map(h => [h.id, h])).values()]); setCursor(p.siguiente); } }
    catch (e) { if (vivo.current) setError(mensajeFallo(e)); }
    finally { if (vivo.current) setCargando(false); }
  }
  return createPortal(<div className={css.capa} data-capa-corte="">
    <div onClick={cerrar} className={css.velo} aria-hidden="true" />
    <aside id="chat-historial" className={css.panel} ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Conversaciones guardadas">
      <header className={css.cabecera}>
        <h2>Historial</h2>
        <BotonIcono icono="X" etiqueta="Cerrar historial" alPulsar={cerrar} />
      </header>
      <div className={css.nuevo}><Boton variante="secundario" icono="Plus" anchoCompleto alPulsar={nuevo}>Nuevo chat</Boton></div>
      <div className={css.desplazable}>
        {!!chats.length && <ul className={css.lista} aria-label="Chats guardados">
          {chats.map(h => <li key={h.id}>
            <button type="button" className={css.chat} aria-current={h.id === activo ? 'page' : undefined} onClick={() => abrir(h.id)}>
              <MessageSquare className={css.iconoFila} size={18} aria-hidden="true" />
              <span className={css.nombre}>{h.titulo || 'Conversación'}</span>
              <time className={css.fecha} dateTime={new Date(h.actualizado_at * 1000).toISOString()}>{fechaCorta.format(h.actualizado_at * 1000)}</time>
            </button>
          </li>)}
        </ul>}
        {!chats.length && !cargando && !error && <p className={css.nota}>Aquí se guardará tu primera conversación.</p>}
        {cargando && <p className={css.nota} role="status">Cargando conversaciones…</p>}
        {error && <p className={css.nota} role="alert">{error} <button type="button" onClick={() => cursor ? void mas() : setIntento(n => n + 1)}>Reintentar</button></p>}
        {cursor && !cargando && !error && <button className={css.mas} type="button" onClick={() => void mas()}>Ver anteriores</button>}
      </div>
      <details className={css.datos}><summary>Acerca de este chat</summary><p>{proveedor === 'codex' ? 'Esta conversación se guarda en CUTGC y en el proyecto vinculado de Codex. Tu PC procesa los mensajes cuando está encendida y conectada.' : 'CUTGC incorpora información de tus prendas, muestras y ventas cuando es pertinente para la conversación.'}</p></details>
    </aside>
  </div>, document.body);
}
