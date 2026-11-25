import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, ArrowUpRight, CalendarDays, Clapperboard, Lightbulb, Menu, Shirt, SquarePen, X } from 'lucide-react';
import { CabeceraChat } from '../../raiz/CabeceraChat';
import { Logo } from '../../raiz/Logo';
import { FotoPrenda, SelectorPrenda, usePrendas } from './Prendas';
import { Respuesta } from './Respuesta';
import { useHilo } from './useHilo';
import type { ProveedorChat } from './servicio';
import css from './chat.module.css';

const sugerencias = [
  { titulo: 'Ideas para mis prendas', corto: 'Ideas', icono: Lightbulb, texto: '¿Qué prendas de mi catálogo me conviene grabar esta semana y por qué?' },
  { titulo: 'Escribir un guion', corto: 'Guion', icono: Clapperboard, texto: 'Ayúdame a escribir un guion corto para TikTok. Empecemos por elegir la prenda y el gancho.' },
  { titulo: 'Planear una grabación', corto: 'Grabación', icono: CalendarDays, texto: 'Quiero planear una sesión de grabación con mis prendas y muestras. ¿Cómo organizamos las tomas?' },
];
type Props = {
  scope: string; id: string; existe: boolean; productoInicial: string | null; historial: boolean; compacto: boolean;
  menu: () => void; nuevo: () => void; guardarRuta: () => void; verificarCuenta: () => void;
  errorCuenta: string; cargandoCuenta: boolean; proveedor: ProveedorChat | undefined;
};
export function Conversacion(p: Props) {
  const cabeceraMarco = useContext(CabeceraChat);
  const [texto, setTexto] = useState(''), [seleccion, elegir] = useState<string | null | undefined>(p.productoInicial ?? undefined);
  const hilo = useHilo(p.scope, p.id, p.existe, p.guardarRuta, p.verificarCuenta, envio => {
    setTexto(actual => actual.trim() ? envio.texto + '\n' + actual : envio.texto); elegir(envio.producto_id ?? null);
  }, p.proveedor === 'codex');
  const [selector, mostrarSelector] = useState(false);
  const mensajes = hilo.chat?.mensajes ?? [];
  const ultimoProducto = mensajes.length ? mensajes[mensajes.length - 1]?.producto_id : null;
  const producto = seleccion === undefined ? hilo.pendiente?.producto_id ?? ultimoProducto ?? null : seleccion;
  const hayOtrasPrendas = mensajes.some(m => m.rol === 'usuario' && m.producto_id && m.producto_id !== producto);
  const catalogo = usePrendas(p.scope ? producto : null, !!p.scope && (selector || hayOtrasPrendas));
  const prenda = catalogo.prendas.find(x => x.product_id === producto);
  function adjuntoMensaje(id: string | null) {
    if (!id) return null;
    const adjunta = catalogo.prendas.find(pr => pr.product_id === id);
    return <a className={css.adjuntoMensaje} href={'#/productos/' + encodeURIComponent(id)} title={adjunta?.nombre}>
      <FotoPrenda prenda={adjunta} /><span>{adjunta?.nombre ?? 'Ver prenda'}</span><ArrowUpRight size={15} aria-hidden="true" />
    </a>;
  }
  const campo = useRef<HTMLTextAreaElement>(null), scroll = useRef<HTMLDivElement>(null), cercaFinal = useRef(true);
  const vacio = !mensajes.length && !hilo.pendiente && !hilo.cargando && !hilo.falloLectura;
  const bloqueado = !p.scope || hilo.cargando || hilo.falloLectura || !!hilo.pendiente || hilo.enviando;
  useLayoutEffect(() => {
    if (campo.current) { campo.current.style.height = 'auto'; campo.current.style.height = Math.min(campo.current.scrollHeight, 150) + 'px'; }
  }, [texto, vacio]);
  useEffect(() => {
    if (scroll.current && cercaFinal.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [mensajes.length, hilo.pendiente, hilo.error]);
  function enviar() { if (hilo.enviar(texto, producto)) { cercaFinal.current = true; setTexto(''); } }
  const compositor = <form className={css.compositor} aria-label="Redactar mensaje"
    onMouseDown={e => {
      // Al ocultar el teclado, Android mueve el botón antes de despachar el clic.
      if (document.activeElement === campo.current && e.target instanceof Element && e.target.closest('button')) e.preventDefault();
    }}
    onSubmit={e => { e.preventDefault(); enviar(); }}>
    {producto && <div className={css.seleccion}><FotoPrenda prenda={prenda} /><span title={prenda?.nombre}>{prenda?.nombre ?? 'Prenda seleccionada'}</span>
      <button type="button" aria-label="Quitar prenda" disabled={bloqueado} onClick={() => elegir(null)}><X size={15} /></button></div>}
    <textarea aria-label="Mensaje" placeholder={p.cargandoCuenta ? 'Abriendo tu chat…' : p.proveedor === 'codex' && p.scope ? 'Pide un guion o una imagen…' : 'Escribe un mensaje…'}
      readOnly={!p.scope || p.cargandoCuenta} aria-busy={p.cargandoCuenta || undefined} ref={campo} rows={1} maxLength={4000} value={texto}
      onChange={e => setTexto(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
          e.preventDefault(); if (!bloqueado) enviar();
        }
      }}/>
    <button className={css.adjuntar} type="button" disabled={bloqueado} onClick={() => mostrarSelector(true)} aria-label="Elegir una prenda" title="Elegir una prenda"><Shirt size={20} aria-hidden="true" /><span>Prenda</span></button>
    <button className={css.enviar} type="submit" aria-label="Enviar mensaje" title="Enviar mensaje" disabled={bloqueado || !texto.trim()}><ArrowUp size={21} aria-hidden="true" /></button>
  </form>;
  const aviso = p.errorCuenta || hilo.error;
  const reintento = p.errorCuenta ? p.verificarCuenta : hilo.falloLectura ? hilo.recargar : hilo.pendiente ? hilo.reintentar : () => campo.current?.focus();
  const accionError = !p.errorCuenta && !hilo.falloLectura && !hilo.pendiente ? 'Revisar mensaje' : 'Reintentar';
  const nombreChat = p.proveedor === 'codex' ? 'Chat con Codex' : 'Chat IA';
  const cabecera = <div className={css.barra}>
      <button type="button" className={css.icono} aria-label={p.historial ? 'Cerrar historial' : 'Abrir historial'} title="Conversaciones" aria-expanded={p.historial} aria-controls="chat-historial" onClick={p.menu}><Menu size={22} /></button>
      <div className={css.titulo}>{hilo.chat?.titulo && <span>{nombreChat}</span>}<h1 title={hilo.chat?.titulo || undefined}>{hilo.chat?.titulo || nombreChat}</h1></div>
      <button type="button" className={css.nuevoChat} aria-label="Empezar un chat nuevo" title="Nuevo chat" onClick={p.nuevo}><SquarePen size={19} aria-hidden="true" />{!p.compacto && <span>Nuevo chat</span>}</button>
    </div>;
  return <div className={css.conversacion}>
    {cabeceraMarco ? createPortal(cabecera, cabeceraMarco) : <header>{cabecera}</header>}
    <div className={css.cuerpo} data-inicio={vacio ? '' : undefined}>
    {vacio ? <div className={css.bienvenida}><Logo tamano={36} /><h2>¿Qué creamos hoy?</h2></div> :
      <div className={css.scroll} ref={scroll} onScroll={e => { const n = e.currentTarget; cercaFinal.current = n.scrollHeight - n.scrollTop - n.clientHeight < 140; }}>
        <div className={css.columna}>
          {hilo.cargando && <p role="status" className={css.nota}>Abriendo conversación…</p>}
          <div role="log" aria-label="Mensajes" aria-live="polite" aria-relevant="additions">
            {mensajes.map(m =>
              <article key={m.solicitud_id + m.rol} aria-label={m.rol === 'usuario' ? 'Tu mensaje' : 'Respuesta de CUTGC'} className={m.rol === 'usuario' ? css.usuario : css.asistente}>
                {m.rol === 'usuario' ? <>{adjuntoMensaje(m.producto_id)}<p>{m.texto}</p></> :
                  <><div className={css.firmaRespuesta}><Logo tamano={21} /><span>{p.proveedor === 'codex' ? 'Codex' : 'CUTGC'}</span></div><Respuesta texto={m.texto} scope={p.scope} chat={p.id} imagenes={m.imagenes ?? []} /></>}</article>)}
            {hilo.pendiente && <article aria-label="Tu mensaje pendiente" className={css.usuario}>{adjuntoMensaje(hilo.pendiente.producto_id)}<p>{hilo.pendiente.texto}</p></article>}
          </div>
          {hilo.pendiente?.estado === 'procesando' && <div className={css.pensando} role="status"><Logo tamano={20} /><span>{p.proveedor === 'codex' ? 'Esperando a Codex en tu PC' : 'Preparando respuesta'}<span aria-hidden="true">…</span></span></div>}
          {aviso || hilo.pendiente?.estado === 'fallido' ? <div className={css.aviso} role="alert">{aviso || 'Tu mensaje está guardado. La respuesta quedó pendiente.'} <button type="button" disabled={hilo.enviando} onClick={reintento}>{accionError}</button></div> : null}
        </div></div>}
    <div className={css.pie}><div className={css.columna}>{compositor}</div></div>
    {vacio && <div className={css.atajosInicio}>
      <div className={css.sugerencias} role="group" aria-label="Ideas para empezar">{sugerencias.map(({ titulo, corto, texto: ejemplo, icono: Icono }) =>
        <button type="button" key={titulo} aria-label={titulo} disabled={bloqueado} onClick={() => { setTexto(ejemplo); campo.current?.focus(); }}><Icono size={16} aria-hidden="true" /><span>{p.compacto ? corto : titulo}</span></button>)}</div>
      {aviso && <div role="alert" className={css.aviso}>{aviso} <button type="button" onClick={reintento}>{accionError}</button></div>}
      {p.cargandoCuenta && <p role="status" className={css.nota}>Conectando con tu estudio…</p>}
    </div>}
    </div>
    {selector && <SelectorPrenda {...catalogo} actual={producto} elegir={prenda => { elegir(prenda.product_id); mostrarSelector(false); campo.current?.focus(); }} cerrar={() => mostrarSelector(false)} />}
  </div>;
}
