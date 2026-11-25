import { Pantalla } from '@/app';
import { Boton, Icono } from '@/componentes';
import type { FechaLocal, VideoCatalogo } from '@/contrato';
import { useConsulta, useSesion } from '@/datos';
import { esPendiente, formato, hoyLocal } from '@/dominio';
import { FotoBase } from '../../componentes/Foto';
import { PARAMS_PENDIENTES, useAhora } from '../../raiz/datosMarco';
import { EnlaceOriginal } from '../../componentes/EnlaceOriginal';
import { videoPublicoDisplay, type Feed } from './cuenta';
import css from './inicio.module.css';

type DatosCuenta = { datos: Feed; actualizar: () => void };

const ESTADOS = {
  cargando: ['Cargando tus videos…', ''],
  conectar: ['Conecta tu cuenta de TikTok', 'Autoriza la lectura de tus videos públicos para reproducirlos aquí.'],
  permiso: ['Falta el permiso para leer videos', 'Revisa los permisos que concediste a CUTGC en TikTok.'],
  sincronizar: ['Tus videos esperan su primera sincronización', 'Abre la conexión de TikTok para iniciar la lectura de tus publicaciones.'],
  sync_error: ['No se completó la sincronización', 'Revisa la conexión con TikTok para volver a sincronizar tus publicaciones.'],
  bloqueado: ['Lectura de videos pendiente', 'CUTGC aún debe habilitar la lectura de TikTok en este espacio. Mientras tanto, puedes revisar tu actividad.'],
  cuenta: ['Verifica tu cuenta de TikTok', 'Vincula la misma cuenta que usas en TikTok Shop.'],
  error: ['No pudimos cargar tus videos', 'Revisa tu conexión y vuelve a intentarlo.'],
  listo: ['Aún no hay videos públicos', 'Aquí aparecerán las publicaciones que TikTok sincronice de tu cuenta.'],
} as const;

export function EstadoCuenta({ datos, actualizar }: DatosCuenta) {
  const [titulo, texto] = ESTADOS[datos.estado];
  const conexion = datos.estado !== 'listo' && datos.estado !== 'error' && datos.estado !== 'cargando';
  return <div className={css.estado}>
    <Icono nombre="Clapperboard" tamano={24} className={css.iconoEstado ?? ''} />
    <div role="status"><strong>{titulo}</strong>{texto && <p>{texto}</p>}</div>
    {datos.estado === 'bloqueado' ? <a href="#/bandeja" className={css.accionEstado}>Ver mi actividad</a> : conexion ? <a href="#/ajustes/metricas" className={css.accionEstado}>Revisar conexión de TikTok</a>
      : datos.estado !== 'cargando' && <Boton icono="RefreshCw" alPulsar={actualizar}>Actualizar</Boton>}
  </div>;
}

function Publicacion({ video, primera = false }: { video: VideoCatalogo; primera?: boolean }) {
  const titulo = video.descripcion?.trim() || 'Video publicado';
  const rutaPortada = '/img/v/' + video.content_id;
  const portada = video.portada?.split('?')[0] === rutaPortada ? video.portada : null;
  const duracion = video.duracion_s;
  const fecha = video.publicado_at != null && Number.isFinite(new Date(video.publicado_at * 1000).valueOf()) ? video.publicado_at : null;

  return <article className={css.publicacion} aria-labelledby={'inicio-video-' + video.content_id}>
    <div className={css.informacion}>
      {portada && <figure className={css.portada}>
        <span className={css.imagen}>
          <FotoBase url={portada} alt={'Portada de ' + titulo} anchoCss={120} llenar prioridad={primera ? 'alta' : 'normal'}
            respaldo={<span className={css.sinPortada}><Icono nombre="Image" tamano={18} />Sin portada</span>} />
        </span>
        <figcaption>Portada</figcaption>
      </figure>}
      <div className={css.fichaVideo}>
        <h3 id={'inicio-video-' + video.content_id}>{titulo}</h3>
        <ul className={css.detallesVideo} aria-label="Datos de la publicación">
          {fecha != null && <li>{formato.fechaCorta(fecha)}</li>}
          {duracion != null && Number.isFinite(duracion) && duracion > 0 && <li>{Math.floor(duracion / 60)}:{String(Math.floor(duracion % 60)).padStart(2, '0')} min</li>}
          {video.vistas != null && <li>{formato.numero(video.vistas)} {video.vistas === 1 ? 'vista' : 'vistas'}</li>}
        </ul>
      </div>
    </div>
    <div className={css.accionesVideo}>
      <EnlaceOriginal id={video.content_id} enlace={video.enlace} titulo={titulo} className={css.original!} />
      <a className={css.interno} href={'#/inicio?video=' + encodeURIComponent(video.content_id)}
        aria-label={'Ver en CUTGC: ' + titulo}>Ver en CUTGC <Icono nombre="ChevronRight" tamano={16} /></a>
    </div>
  </article>;
}

function MisVideos({ datos, actualizar, videos }: DatosCuenta & { videos: VideoCatalogo[] }) {
  const primero = videos[0];
  const siguientes = videos.slice(1, 4);
  return <section className={css.videos} aria-labelledby="inicio-mis-videos">
    <header className={css.seccion}>
      <h2 id="inicio-mis-videos">Mis videos</h2>
      <a href="#/videos?segmento=todos">Ver todos <Icono nombre="ArrowRight" tamano={16} /></a>
    </header>
    {primero && datos.estado === 'listo' ? <div className={css.biblioteca}>
      <p className={css.cuenta}>{datos.usuario ? <>Publicaciones de <strong>@{datos.usuario.replace(/^@/, '')}</strong></> : 'Publicaciones públicas de TikTok'}</p>
      <Publicacion key={primero.content_id} video={primero} primera />
      {siguientes.length > 0 && <details className={css.masVideos}>
        <summary>Más publicaciones <Icono nombre="ChevronDown" tamano={16} /></summary>
        {siguientes.map(video => <Publicacion key={video.content_id} video={video} />)}
      </details>}
    </div> : <EstadoCuenta datos={datos} actualizar={actualizar} />}
    <a className={css.entradaManual} href="#/ver-video">
      <Icono nombre="Link" tamano={18} />Abrir un enlace o archivo<Icono nombre="ChevronRight" tamano={16} />
    </a>
  </section>;
}

function VentasDelDia({ hoy, sinVideosPublicos }: { hoy: FechaLocal; sinVideosPublicos: boolean }) {
  const sesion = useSesion();
  const hayDatos = sesion.datos?.datos.hay_datos === true || sesion.datos?.datos.ultima_sync_ok_at != null;
  const dashboard = useConsulta('dashboard', { periodo: '30d' }, { activa: hayDatos });
  const dia = hayDatos ? dashboard.datos?.actualidad?.hoy : undefined;
  const historial = sinVideosPublicos && hayDatos
    ? <a className={css.enlace} href="#/videos">Videos con ventas <Icono nombre="ArrowRight" tamano={16} /></a>
    : null;
  const copia = dia && (dia.fecha !== hoy || dashboard.fuente === 'copia' || !!dashboard.error);
  if (dia) return <section className={css.corte} aria-labelledby="inicio-ventas">
    <h3 id="inicio-ventas">{dia.fecha !== hoy ? 'Ventas del ' + formato.fechaCorta(dia.fecha) : 'Ventas de hoy'}</h3>
    <strong className={css.cifra}>{formato.dinero(dia.ventas_centavos, { decimales: true })}</strong>
    <dl className={css.desglose}>
      <div><dt>Pedidos pagados</dt><dd>{formato.numero(dia.pedidos_validos)}</dd></div>
      <div><dt>Comisión estimada</dt><dd>{formato.dinero(dia.comision_estimada_centavos, { decimales: true })}</dd></div>
    </dl>
    {copia && <p className={css.fuente} role="status">{dashboard.fuente === 'copia' ? 'Copia guardada' : 'Último registro disponible'} · {formato.fechaCorta(dia.fecha)}</p>}
    <div className={css.accionesAgenda}><a className={css.enlace} href="#/ventas/pedidos">Ver pedidos <Icono nombre="ArrowRight" tamano={16} /></a>{historial}</div>
  </section>;
  const error = sesion.error || dashboard.error;
  const cargando = sesion.cargando || (hayDatos && dashboard.cargando);
  const conectar = !error && !cargando && sesion.datos?.conexion.estado !== 'conectada';
  return <section className={css.corte} aria-labelledby="inicio-ventas">
    <h3 id="inicio-ventas">Ventas de hoy</h3>
    <p role={error ? 'alert' : 'status'}>{error ? 'No pudimos leer las ventas.' : cargando ? 'Consultando ventas…'
      : conectar ? 'Conecta TikTok Shop para consultar tus ventas.' : 'A la espera de ventas sincronizadas.'}</p>
    {error ? <Boton tamano="sm" alPulsar={() => void (sesion.error ? sesion : dashboard).refrescar()}>Reintentar ventas</Boton>
      : conectar && <a className={css.enlace} href="#/ajustes/tiktok">Conectar TikTok Shop <Icono nombre="ArrowRight" tamano={16} /></a>}
    {historial}
  </section>;
}

function AgendaDelDia({ hoy }: { hoy: FechaLocal }) {
  const muestras = useConsulta('muestras', PARAMS_PENDIENTES);
  const planeadas = muestras.datos?.items.filter(m => esPendiente(m) && m.avance.etapa === 'planeada' && m.avance.fecha_planeada === hoy);
  const primera = planeadas?.[0];
  return <section className={css.agenda} aria-labelledby="inicio-grabacion">
    <h3 id="inicio-grabacion">Por grabar hoy</h3>
    {primera && planeadas ? <>
      <strong>{planeadas.length === 1 ? '1 prenda en tu agenda' : formato.numero(planeadas.length) + ' prendas en tu agenda'}</strong>
      <a className={css.muestra} href={'#/muestras/m/' + encodeURIComponent(primera.application_id)}>
        <Icono nombre="Shirt" tamano={18} /><span>{primera.producto.titulo_corto || primera.producto.titulo || 'Ver muestra'}</span><Icono nombre="ArrowRight" tamano={16} />
      </a>
    </> : <p role="status">{planeadas ? 'No hay grabaciones planeadas para hoy.' : muestras.error ? 'No pudimos leer tu agenda.' : 'Consultando tu agenda…'}</p>}
    {planeadas && (muestras.fuente === 'copia' || muestras.error) && <p className={css.fuente}>Agenda guardada en el dispositivo</p>}
    {!planeadas && muestras.error && <Boton tamano="sm" alPulsar={() => void muestras.refrescar()}>Reintentar agenda</Boton>}
    <div className={css.accionesAgenda}><a className={css.enlace} href="#/muestras/agenda">Agenda <Icono nombre="ArrowRight" tamano={16} /></a>
      <a className={css.enlace} href="#/muestras/plan">Plan de prendas</a></div>
  </section>;
}

export function InicioFeed({ datos, actualizar }: DatosCuenta) {
  const hoy = hoyLocal(useAhora(60_000));
  const videos = datos.estado === 'listo' ? datos.videos.filter(videoPublicoDisplay) : [];
  return <Pantalla titulo="Hoy" lista className={css.inicio!}>
    <header className={css.encabezado}>
      <div><h1>Hoy</h1><p>{formato.fechaLarga(hoy)}</p></div>
      <a href="#/videos/publicar" className={css.publicar}><Icono nombre="Plus" tamano={18} />Publicar video</a>
    </header>
    <div className={css.columnas}>
      <MisVideos datos={datos} actualizar={actualizar} videos={videos} />
      <section className={css.actividad} aria-labelledby="inicio-actividad">
        <header className={css.seccion}><h2 id="inicio-actividad">Actividad de hoy</h2>
          <a href="#/hoy" aria-label="Ver resumen de hoy">Ver resumen <Icono nombre="ArrowRight" tamano={16} /></a></header>
        <VentasDelDia hoy={hoy} sinVideosPublicos={videos.length === 0} /><AgendaDelDia hoy={hoy} />
      </section>
    </div>
  </Pantalla>;
}
