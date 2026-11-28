import type { ReactElement } from 'react';
import {
  ArrowRight, Bell, CalendarDays, ChartNoAxesCombined, ChevronRight, CircleUserRound,
  Film, ListVideo, LogOut, Plus, MessageCircle, MessagesSquare, NotebookPen, Palette, Settings,
  Shield, Sparkles, Store, TrendingUp, Video, Megaphone, type LucideIcon,
} from 'lucide-react';
import { Pantalla } from '@/app';
import { AvatarCuenta, Foto, useToast } from '@/componentes';
import { useConsulta, useSesion } from '@/datos';
import { esPendiente, formato, hoyLocal } from '@/dominio';
import { PARAMS_PENDIENTES, useAhora } from '../../raiz/datosMarco';
import { esNube, cerrarSesionNube } from '../../nube/entorno';
import css from './Espacio.module.css';

type Acceso = { ruta: string; texto: string; icono: LucideIcon; detalle?: string };

function Accesos({ titulo, items }: { titulo: string; items: Acceso[] }): ReactElement {
  return <section className={css.grupo} aria-label={titulo}>
    <h2>{titulo}</h2>
    <ul className={css.lista}>
      {items.map(({ ruta, texto, icono: Icono, detalle }) => <li key={ruta}>
        <a href={'#' + ruta}>
          <span className={css.icono}><Icono size={21} aria-hidden="true" /></span>
          <span className={css.concepto}><strong>{texto}</strong>{detalle && <small>{detalle}</small>}</span>
          <ArrowRight size={18} aria-hidden="true" className={css.flecha} />
        </a>
      </li>)}
    </ul>
  </section>;
}

function GrabacionesPendientes(): ReactElement {
  const consulta = useConsulta('muestras', PARAMS_PENDIENTES);
  const hoy = hoyLocal(useAhora(60_000));
  const grabaciones = (consulta.datos?.items ?? []).flatMap(muestra => {
    const fecha = muestra.avance.fecha_planeada;
    return esPendiente(muestra) && muestra.avance.etapa === 'planeada' && fecha ? [{ muestra, fecha }] : [];
  }).sort((a, b) => a.fecha.localeCompare(b.fecha));
  return <section className={css.programacion} aria-labelledby="contenido-grabaciones">
    <div className={css.filaTitulo}>
      <h2 id="contenido-grabaciones">Grabaciones pendientes</h2>
      <a href="#/muestras/agenda">Ver agenda <ArrowRight size={16} aria-hidden="true" /></a>
    </div>
    {consulta.error && <div className={css.estado} role="status">
      <p>{consulta.datos ? 'No pudimos actualizar las grabaciones. Mostramos la última lista disponible.' : 'No pudimos cargar tus grabaciones.'}</p>
      <button type="button" className={css.textual} onClick={() => void consulta.refrescar()}>Reintentar</button>
    </div>}
    {!consulta.error && consulta.fuente === 'copia' && <p className={css.estado} role="status">Agenda guardada en este dispositivo</p>}
    {grabaciones.length > 0 ? <ol className={css.grabaciones}>{grabaciones.slice(0, 4).map(({ muestra, fecha }) =>
      <li key={muestra.application_id}><a href={'#/muestras/m/' + encodeURIComponent(muestra.application_id)}>
        {muestra.producto.imagen && <Foto url={muestra.producto.imagen} alt="" anchoCss={56} proporcion="1:1" className={css.fotoPrenda!} />}
        <div className={css.concepto}>
          <time dateTime={fecha}>{fecha === hoy ? 'Hoy · ' : fecha < hoy ? 'Atrasada · ' : ''}{formato.fechaConDia(fecha)}</time>
          <strong>{muestra.producto.titulo_corto || muestra.producto.titulo || 'Prenda ' + muestra.producto.product_id}</strong>
          {muestra.tienda.nombre && <small>{muestra.tienda.nombre}</small>}
        </div>
        <ChevronRight size={20} className={css.flecha} aria-hidden="true" />
      </a></li>)}</ol>
      : consulta.datos ? <div className={css.estado}>
        <p>Todavía no hay prendas con fecha de grabación.</p><a href="#/muestras/plan">Planear prendas <ArrowRight size={16} aria-hidden="true" /></a>
      </div>
      : !consulta.error && <p className={css.estado} role="status">Consultando grabaciones…</p>}
  </section>;
}

export function PantallaCrear(): ReactElement {
  return <Pantalla titulo="Contenido" lista className={css.espacio!}>
    <header className={css.cabeceraContenido}>
      <h1 className={css.titulo}>Contenido</h1>
      <a href="#/videos/publicar" className={css.publicar}><Plus size={18} aria-hidden="true" />Publicar video</a>
    </header>
    <GrabacionesPendientes />
    <div className={css.columnas}>
      <div className={css.pila}>
        <Accesos titulo="Biblioteca de videos" items={[
          { ruta: '/videos?segmento=todos', texto: 'Todos mis videos', icono: Film },
          { ruta: '/videos', texto: 'Videos con ventas', icono: ChartNoAxesCombined },
          { ruta: '/crear/publicidad', texto: 'Publicidad en TikTok', detalle: 'Promociona tus videos y consulta TikTok Ads Manager.', icono: Megaphone },
        ]} />
        <Accesos titulo="Ideas y guiones" items={[
          { ruta: '/tendencias', texto: 'Tendencias', icono: TrendingUp },
          { ruta: '/ia', texto: 'Estudio IA', detalle: 'Prepara un guion para tus prendas.', icono: Sparkles },
        ]} />
      </div>
      <Accesos titulo="Planificar y grabar" items={[
        { ruta: '/muestras/plan', texto: 'Plan de prendas', detalle: 'Reparte las prendas entre los días de grabación.', icono: ListVideo },
        { ruta: '/muestras/agenda', texto: 'Agenda de contenido', detalle: 'Consulta o cambia las fechas de tus videos.', icono: CalendarDays },
        { ruta: '/muestras/sesion', texto: 'Sesión de grabación', detalle: 'Marca las prendas que ya grabaste.', icono: Video },
      ]} />
    </div>
  </Pantalla>;
}

function ProximosRecordatorios(): ReactElement {
  const consulta = useConsulta('recordatorios', {});
  const proximos = (consulta.datos?.items ?? []).filter(r => r.estado === 'activo')
    .sort((a, b) => a.vence_at - b.vence_at).slice(0, 3);
  return <section className={css.grupo} aria-label="Recordatorios">
    <div className={css.filaTitulo}>
      <h2>Próximos recordatorios</h2>
      <a href="#/recordatorios" aria-label="Ver todos los recordatorios">Ver todos <ArrowRight size={15} aria-hidden="true" /></a>
    </div>
    {consulta.error && <p role="status">{consulta.datos ? 'No se pudo actualizar la lista.' : 'No se pudieron cargar tus recordatorios.'}{' '}
      <button type="button" className={css.textual} onClick={() => void consulta.refrescar()}>Reintentar</button></p>}
    {proximos.length > 0 ? <ul className={css.lista}>{proximos.map(r => <li key={r.id}>
      <a href="#/recordatorios">
        <span className={css.icono}><Bell size={20} aria-hidden="true" /></span>
        <span className={css.concepto}><strong>{r.titulo}</strong><small>{formato.fechaConDia(r.vence_at)} · {formato.hora(r.vence_at)}</small></span>
        <ArrowRight size={18} aria-hidden="true" className={css.flecha} />
      </a>
    </li>)}</ul> : !consulta.error && <p role="status">{consulta.cargando && !consulta.datos
      ? 'Cargando recordatorios…' : 'No tienes recordatorios pendientes.'}</p>}
  </section>;
}

export function PantallaBandeja(): ReactElement {
  return <Pantalla titulo="Actividad" lista className={css.espacio!}>
    <h1 className={css.titulo}>Actividad</h1>
    <div className={css.columnas}>
      <div className={css.pila}>
        <ProximosRecordatorios />
        <Accesos titulo="Seguimiento" items={[
          { ruta: '/muestras/avisos', texto: 'Avisos a tiendas', detalle: 'Confirma los avisos de tus colaboraciones.', icono: Store },
          { ruta: '/notas', texto: 'Notas', detalle: 'Consulta o edita tus apuntes.', icono: NotebookPen },
        ]} />
      </div>
      <Accesos titulo="Conversaciones" items={[
        { ruta: '/comunidad', texto: 'Comunidad', detalle: 'Comentarios y mensajes de TikTok.', icono: MessagesSquare },
        { ruta: '/chat', texto: 'Chat IA', icono: MessageCircle },
      ]} />
    </div>
  </Pantalla>;
}

export function PantallaPerfil(): ReactElement {
  const sesion = useSesion();
  const cuenta = sesion.datos?.cuenta;
  const toast = useToast();
  const salir = () => void cerrarSesionNube().catch(() => toast.mostrar({ tono: 'error', texto: 'No pudimos cerrar la sesión. Inténtalo de nuevo.' }));
  return <Pantalla titulo="Cuenta" lista className={css.espacio!}>
    <h1 className={css.titulo}>Cuenta</h1>
    <header className={css.identidad}>
      <span className={css.avatar}>{cuenta ? <AvatarCuenta username={cuenta.username} url={cuenta.avatar} tamano={40} /> : <CircleUserRound size={36} aria-hidden="true" />}</span>
      <div>
        <h2>{cuenta ? '@' + cuenta.username : 'TikTok Shop'}</h2>
        <a href="#/ajustes/tiktok">Revisar conexión de TikTok Shop <ChevronRight size={14} aria-hidden="true" /></a>
        {sesion.error ? <p role="status">No pudimos actualizar la cuenta. <button type="button" className={css.textual} onClick={() => void sesion.refrescar()}>Reintentar</button></p>
          : sesion.cargando && !sesion.datos && <p role="status">Cargando la cuenta…</p>}
      </div>
    </header>
    <div className={css.columnas}>
      <Accesos titulo="Conexiones" items={[
        { ruta: '/ajustes/metricas', texto: 'Métricas de tus videos', detalle: 'Revisa el permiso de lectura de TikTok.', icono: ChartNoAxesCombined },
        ...(esNube() ? [{ ruta: '/ajustes/comunidad', texto: 'Permisos de comunidad', detalle: 'Comentarios y mensajes de TikTok.', icono: MessagesSquare }] : []),
      ]} />
      <Accesos titulo="Preferencias" items={[
        { ruta: '/ajustes/apariencia', texto: 'Apariencia', icono: Palette },
        { ruta: '/ajustes/recordatorios', texto: 'Avisos y recordatorios', icono: Bell },
        { ruta: '/ajustes/datos', texto: 'Privacidad y datos', icono: Shield },
        { ruta: '/ajustes', texto: 'Todos los ajustes', icono: Settings },
      ]} />
    </div>
    {esNube() && <button className={css.cerrar} type="button" onClick={salir}><LogOut size={18} aria-hidden="true" />Cerrar sesión</button>}
  </Pantalla>;
}
