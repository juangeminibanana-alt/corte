/**
 * #/videos · Galería de videos (01_ux §4.12, C4). Encabezado con «40 videos con pedidos · 35 con ventas · 6 vendieron
 * en los últimos 7 días» y la nota de la fecha. Controles en una fila arriba de lo que filtran (02 §7.11): rango (por
 * omisión «Todo», se recuerda aparte de Ventas), orden, filtros y vista. La galería es de MiniaturaVideo: portada = foto
 * del producto con el rótulo «Foto del producto» (o póster tipográfico si no hay foto). En Windows también hay tabla.
 * rev. 5 (Display API): con las métricas de TikTok, la portada es la REAL del video ('/img/v') cuando existe; tarjetas y
 * tabla llevan vistas, likes, comentarios, compartidos y «pedidos por 1,000 vistas», y se puede ordenar por vistas y por
 * conversión. Un video sin cifras de TikTok (privado o borrado) lo dice; uno con vistas y sin ventas válidas se marca.
 * La lista sale de tus ventas. rev. 6: si el hub tiene el catálogo (capacidades.catalogo_videos), las pestañas «Con
 * ventas | Todos» (Cabecera.tsx) llevan a «Todos» (Catalogo.tsx), con los videos publicados aunque no hayan vendido. La
 * pantalla abre en «Con ventas»; ?segmento=todos abre «Todos». Las dos vistas comparten encabezado y <Pantalla>: cambiar
 * de pestaña no mueve el foco ni vuelve a montar el encabezado.
 */
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import type * as C from '@/contrato';
import { useConsulta, useSesion, useSync, type EstadoConsulta } from '@/datos';
import { Pantalla, navegar, useClaseAncho, useParametro } from '@/app';
import { CampoTexto, ChipFiltro, EstadoVacio, Foto, Icono, Menu, Tabla, type ColumnaTabla } from '@/componentes';
import { formato } from '@/dominio';
import { columnasVideos } from '@/bloques';
import { CabeceraVideos, PestanasVideos } from './Cabecera';
import { VistaCatalogo } from './Catalogo';
import { CargaRejilla, ErrorVista } from './Estados';
import { useColumnasQueCaben } from './ajusteColumnas';
import {
  ORDENES_METRICAS, RANGOS, REGLA_COLUMNAS, cifraCompacta, esOrden, esRango, filtrarVideos, hayMetricas, idsVendiendo, mapaNombres,
  nombreVideo, ordenarVideos, ordenesPara, portadaDe, rankingPorComision, resumenVideos, textoPorMil, type FiltrosVideos,
} from './logica';
import { PARAMS_CATALOGO, vistaVideos } from './logicaCatalogo';
import { T, type ClaveRango } from './textos';
import { cx, guardarLocal, leerLocal, rutaVideo, useClicReciente } from './util';
import css from './videos.module.css';

const CLAVE_RANGO = 'corte.videos.rango';
const CLAVE_VISTA = 'corte.videos.vista';
type Vista = 'cuadricula' | 'tabla';

/** Rango pedido: «Todo» va sin fechas (lo arma también la copia del celular); los demás con las fechas del hub. */
function useRangoVideos(rango: ClaveRango): { params: { desde?: C.FechaLocal; hasta?: C.FechaLocal } | null; tablero: EstadoConsulta<C.DashboardResponse> } {
  const tablero = useConsulta('dashboard', { periodo: rango === 'todo' ? '30d' : rango }, { activa: rango !== 'todo' });
  if (rango === 'todo') return { params: {}, tablero };
  const p = tablero.datos?.periodo;
  return { params: p ? { desde: p.desde, hasta: p.hasta } : null, tablero };
}

/** Celda «Video» de la tabla: portada 9:16 (la real de TikTok o la foto del producto) + nombre corto del producto + «Video 7677…3012». */
function CeldaVideo(p: { video: C.FilaVideo; nombre: string }): ReactElement {
  const v = p.video;
  const idCorto = T.nombreVideo(formato.idCorto(v.content_id));
  const portada = portadaDe(v);
  // Con la foto del producto (C4) el rótulo va en el renglón de abajo: en la miniatura de 28 px no cabe.
  const detalle = [portada.delProducto ? T.fotoDelProducto : null, p.nombre !== idCorto ? idCorto : null].filter(Boolean).join(' · ');
  return (
    <span className={cx(css.celdaVideo)}>
      <Foto url={portada.url} alt="" anchoCss={28} proporcion="9:16" radio="xs" tienda={v.tienda_principal} className={cx(css.celdaVideoFoto)} />
      <span className={cx(css.celdaVideoTextos)}>
        <span className={cx(css.celdaVideoNombre)} title={p.nombre}>{p.nombre}</span>
        {detalle ? <span className={cx(css.celdaVideoId)}>{detalle}</span> : null}
      </span>
    </span>
  );
}

/** Cifra de la tabla alineada a la derecha y tabular; la exacta en el title. «—» sin cifra de TikTok. */
function CeldaCifra(p: { valor: number | null | undefined; texto?: string; fuerte?: boolean }): ReactElement {
  if (p.valor === null || p.valor === undefined) return <span className={cx(css.celdaCifraVacia)} title={T.sinCifrasAyuda}>—</span>;
  return (
    <span className={cx(css.celdaCifra, p.fuerte && css.celdaCifraFuerte)} title={formato.numero(p.valor)}>
      {p.texto ?? cifraCompacta(p.valor)}
    </span>
  );
}

/** rev. 5 · Columnas de TikTok para la tabla (solo si la lista trae las cifras de la Display API). */
function columnasMetricas(): ColumnaTabla<C.FilaVideo>[] {
  return [
    { id: 'vistas', titulo: T.colVistas, ancho: 96, alineacion: 'derecha', celda: (v) => <CeldaCifra valor={v.vistas} fuerte /> },
    {
      id: 'porMil', titulo: T.colPorMil, ancho: 168, alineacion: 'derecha',
      celda: (v) => <CeldaCifra valor={v.pedidos_por_mil_vistas} {...(typeof v.pedidos_por_mil_vistas === 'number' ? { texto: textoPorMil(v.pedidos_por_mil_vistas) } : {})} />,
    },
    { id: 'likes', titulo: T.colLikes, ancho: 96, alineacion: 'derecha', prescindible: true, celda: (v) => <CeldaCifra valor={v.likes} /> },
    { id: 'comentarios', titulo: T.colComentarios, ancho: 120, alineacion: 'derecha', prescindible: true, celda: (v) => <CeldaCifra valor={v.comentarios} /> },
    { id: 'compartidos', titulo: T.colCompartidos, ancho: 120, alineacion: 'derecha', prescindible: true, celda: (v) => <CeldaCifra valor={v.compartidos} /> },
  ];
}

/** Pie de la tarjeta con las cifras de TikTok: «48.2 mil vistas · 2.1 mil likes · …» y «7.10 pedidos por 1,000 vistas». */
function MetricasTarjeta(p: { video: C.FilaVideo }): ReactElement | null {
  const v = p.video;
  if (v.vistas === undefined) return null;
  if (v.vistas === null) {
    return <span className={cx(css.pieSinCifras)} title={T.sinCifrasAyuda}>{T.sinCifras}</span>;
  }
  // Dos renglones fijos (vistas · likes / comentarios · compartidos); cada cifra con su palabra nunca se parte.
  const renglones = [
    [T.vistas(cifraCompacta(v.vistas)), ...(typeof v.likes === 'number' ? [T.likes(cifraCompacta(v.likes))] : [])],
    [
      ...(typeof v.comentarios === 'number' ? [T.comentarios(cifraCompacta(v.comentarios), v.comentarios)] : []),
      ...(typeof v.compartidos === 'number' ? [T.compartidos(cifraCompacta(v.compartidos))] : []),
    ],
  ].filter((r) => r.length > 0);
  return (
    <>
        {typeof v.pedidos_por_mil_vistas === 'number' ? (
          <span className={cx(css.piePorMil)} data-por-mil="">
            {/* En el celular se parte entre «pedidos» y «por 1,000 vistas», nunca a mitad. */}
            <span className={cx(css.sinCorte)}><span className={cx(css.piePorMilCifra)}>{textoPorMil(v.pedidos_por_mil_vistas)}</span> {T.porMilPedidos}</span>{' '}
            <span className={cx(css.sinCorte)}>{T.porMilResto}</span>
          </span>
        ) : null}
        <span className={cx(css.pieMetricas)} data-metricas="">
          {renglones.map((r, j) => (
            <span key={j} className={cx(css.pieRenglon)}>
              {r.map((x, i) => (
                <span key={x}>
                  {i > 0 ? ' · ' : null}
                  <span className={cx(css.sinCorte)}>{x}</span>
                </span>
              ))}
              {j < renglones.length - 1 ? <span className={cx(css.srSolo)}> · </span> : null}
            </span>
          ))}
        </span>
    </>
  );
}

function TarjetaGaleria(p: {
  video: C.FilaVideo;
  nombre: string;
  lugar: number | null;
  vendiendo: boolean;
}): ReactElement {
  const v = p.video;
  const dinero = formato.dinero(v.comision_estimada_centavos);
  const portada = portadaDe(v);
  return (
    <li className={cx(css.videoCard)}>
      <button type="button" className={css.videoAbrir} onClick={() => navegar(rutaVideo(v.content_id))} aria-label={T.verVideo(p.nombre)}>
        <span className={css.videoPortada}>
          {portada.url ? <Foto url={portada.url} alt="" anchoCss={280} proporcion="9:16" radio="xs" className={cx(css.videoFoto)} /> : <span className={css.videoSinPortada}><Icono nombre="Image" tamano={24} /><span>{T.portadaNoDisponible}</span></span>}
        </span>
        <span className={css.videoContenido}>
          <span className={css.videoNombre} title={p.nombre}>{p.nombre}</span>
          <span className={css.videoNumeros}>
            <span><strong>{dinero}</strong><span>{T.kpiComision}</span></span>
            <span><strong>{formato.numero(v.pedidos_validos)}</strong><span>{T.kpiPedidos}</span></span>
          </span>
          {typeof v.vistas === 'number' ? <span className={css.videoVistas}><Icono nombre="Eye" tamano={14} />{T.vistas(cifraCompacta(v.vistas))}</span> : null}
        </span>
      </button>
    </li>
  );
}

/** «Con ventas»: la galería de siempre (sale de tus ventas). Va dentro del <Pantalla> de PantallaVideos. */
function VistaConVentas(p: { alListo: (lista: boolean) => void }): ReactElement {
  const { alListo } = p;
  const [rango, setRangoEstado] = useState<ClaveRango>(() => {
    const r = leerLocal(CLAVE_RANGO);
    return esRango(r) ? r : 'todo';
  });
  const [vista, setVistaEstado] = useState<Vista>(() => (leerLocal(CLAVE_VISTA) === 'tabla' ? 'tabla' : 'cuadricula'));
  const [ordenParam, setOrden] = useParametro('orden');
  const [filtros, setFiltros] = useState<FiltrosVideos>({ soloConVentas: false, vendiendoAhora: false, reembolsoAlto: false, q: '' });
  const [verFiltros, setVerFiltros] = useState(false);
  const ancho = useClaseAncho();
  const conTabla = ancho !== 'compacta';
  const clic = useClicReciente();
  const sync = useSync();

  const { params, tablero } = useRangoVideos(rango);
  const videos = useConsulta('videos', { ...(params ?? {}), limite: 1000 }, { activa: params !== null });
  const tablero7 = useConsulta('dashboard', { periodo: '7d' });
  const p7 = tablero7.datos?.periodo;
  const semana = useConsulta('videos', p7 ? { desde: p7.desde, hasta: p7.hasta, limite: 1000 } : { limite: 1000 }, { activa: !!p7 });
  const productos = useConsulta('productos', { limite: 1000 });

  const errorRango = rango !== 'todo' ? tablero.error : null;
  // Sin las fechas del rango (cargando o sin la PC) la consulta queda inactiva con params {}: lo que guarde la caché para
  // {} es «Todo» y NO se puede mostrar bajo «7 días».
  const items = params !== null && !errorRango ? videos.datos?.items : undefined;
  // rev. 5 · Con las métricas de TikTok (Display API) hay columnas, cifras en las tarjetas y dos órdenes más.
  const conMetricas = hayMetricas(items);
  const ordenPedido = esOrden(ordenParam) ? ordenParam : 'comision';
  const orden = !conMetricas && ORDENES_METRICAS.includes(ordenPedido) ? 'comision' : ordenPedido;
  const nombres = useMemo(() => mapaNombres(productos.datos?.items), [productos.datos]);
  const vendiendo = useMemo(() => (p7 && semana.datos ? idsVendiendo(semana.datos.items) : null), [p7, semana.datos]);
  const resumen = useMemo(() => resumenVideos(items ?? [], vendiendo), [items, vendiendo]);
  const ranking = useMemo(() => rankingPorComision(items ?? []), [items]);
  const visibles = useMemo(() => ordenarVideos(filtrarVideos(items ?? [], filtros, vendiendo, nombres), orden), [items, filtros, vendiendo, nombres, orden]);
  const reembolsoAltos = useMemo(() => filtrarVideos(items ?? [], { ...filtros, reembolsoAlto: true, q: '' }, vendiendo, nombres).length, [items, filtros, vendiendo, nombres]);
  // columnasVideos() de @/bloques no conoce el nombre del producto (FilaVideo.titulo siempre es null, C4): la celda
  // «Video» se cambia por una con el nombre corto del producto de la portada, igual que en la cuadrícula.
  const todasLasColumnas = useMemo(() => {
    const base = columnasVideos().map((c) => (c.id === 'video' ? { ...c, celda: (v: C.FilaVideo) => <CeldaVideo video={v} nombre={nombreVideo(v, nombres)} /> } : c));
    if (!conMetricas) return base;
    // Vistas y «pedidos por 1,000 vistas» junto a la comisión; likes, comentarios y compartidos después de reembolsos.
    const extra = columnasMetricas();
    const salida: ColumnaTabla<C.FilaVideo>[] = [];
    for (const c of base) {
      salida.push(c);
      if (c.id === 'comision') salida.push(...extra.filter((x) => x.id === 'vistas' || x.id === 'porMil'));
      if (c.id === 'reembolsos') salida.push(...extra.filter((x) => x.id !== 'vistas' && x.id !== 'porMil'));
    }
    return salida;
  }, [nombres, conMetricas]);
  const ajuste = useColumnasQueCaben(todasLasColumnas, REGLA_COLUMNAS);

  const setRango = (r: ClaveRango): void => {
    setRangoEstado(r);
    guardarLocal(CLAVE_RANGO, r);
  };
  const setVista = (v: Vista): void => {
    setVistaEstado(v);
    guardarLocal(CLAVE_VISTA, v);
  };
  const cambiar = (c: Partial<FiltrosVideos>): void => setFiltros((f) => ({ ...f, ...c }));
  const hayFiltros = filtros.vendiendoAhora || filtros.reembolsoAlto || filtros.q.trim() !== '' || filtros.soloConVentas;

  const error = errorRango ?? videos.error;
  const cargando = !error && (params === null || videos.cargando || (!items && !videos.error));
  const lista = !!items || !!error;
  useEffect(() => {
    alListo(lista);
  }, [lista, alListo]);

  let cuerpo: ReactElement;
  if (cargando) {
    cuerpo = <CargaRejilla />;
  } else if (error && !items) {
    cuerpo = (
      <ErrorVista
        error={error}
        titulo={T.errorTitulo}
        alReintentar={() => void (errorRango ? tablero.refrescar() : videos.refrescar())}
        {...(rango !== 'todo' ? { textoNecesitaPc: T.necesitaPcRango, accionNecesitaPc: { etiqueta: T.verTodo, alPulsar: () => setRango('todo') } } : {})}
      />
    );
  } else if (!items || items.length === 0 || resumen.conVentas === 0 && filtros.soloConVentas && !hayFiltros) {
    cuerpo = (
      <EstadoVacio
        icono="SquarePlay"
        titulo={T.vacioTitulo}
        texto={T.vacioTexto}
        {...(rango !== 'todo'
          ? { accion: { etiqueta: T.verTodo, alPulsar: () => setRango('todo') } }
          : sync.puede ? { accion: { etiqueta: T.sincronizar, alPulsar: () => void sync.sincronizar() } } : {})}
        className={cx(css.estado)}
      />
    );
  } else if (visibles.length === 0) {
    cuerpo = (
      <EstadoVacio
        icono="Search"
        titulo={T.sinResultados}
        texto={T.sinResultadosTexto}
        accion={{ etiqueta: T.quitarFiltros, alPulsar: () => setFiltros({ soloConVentas: false, vendiendoAhora: false, reembolsoAlto: false, q: '' }) }}
        className={cx(css.estado)}
      />
    );
  } else if (conTabla && vista === 'tabla') {
    cuerpo = (
      <div className={cx(css.tablaMarco)} ref={ajuste.ref} onPointerDownCapture={clic.alPuntero}>
        <Tabla
          etiqueta={T.tablaEtiqueta}
          filas={visibles}
          columnas={ajuste.columnas}
          idFila={(v) => v.content_id}
          alAbrir={(v) => navegar(rutaVideo(v.content_id))}
          alSeleccionar={(v) => {
            if (clic.fueClic()) navegar(rutaVideo(v.content_id));
          }}
          claveScroll={`videos-${rango}-${orden}`}
        />
      </div>
    );
  } else {
    cuerpo = (
      <ul className={cx(css.rejilla)} aria-label={T.rejillaEtiqueta}>
        {visibles.map((v) => (
          <TarjetaGaleria
            key={v.content_id}
            video={v}
            nombre={nombreVideo(v, nombres)}
            lugar={ranking.get(v.content_id) ?? null}
            vendiendo={vendiendo?.has(v.content_id) ?? false}
          />
        ))}
      </ul>
    );
  }

  return (
    <>
      <div className={css.videoHerramientas}>
        <CampoTexto etiqueta="Buscar video o producto" etiquetaOculta tipo="search" placeholder="Buscar video o producto" valor={filtros.q} alCambiar={q => cambiar({ q })} className={cx(css.videoBuscar)} />
        <Menu etiqueta={T.rangos[rango]} icono="CalendarDays" disparador="boton" opciones={RANGOS.map(r => ({ id:r, etiqueta:T.rangos[r], ...(r===rango ? { icono:'Check' as const } : {}), alPulsar:() => setRango(r) }))} />
        <Menu etiqueta={T.orden[orden]} icono="ArrowDownUp" disparador="boton" opciones={ordenesPara(conMetricas).map(o => ({ id:o, etiqueta:T.orden[o], ...(o===orden ? { icono:'Check' as const } : {}), alPulsar:() => setOrden(o==='comision' ? null : o, { reemplazar:true }) }))} />
        <button type="button" className={css.videoControl} data-filtros="" aria-label="Filtros de videos" aria-expanded={verFiltros} aria-controls="filtros-videos" onClick={() => setVerFiltros(v => !v)}>Filtros<Icono nombre="ChevronDown" tamano={16} /></button>
        {conTabla ? <div className={css.videoVistasControl} aria-label="Vista de videos"><button type="button" className={css.videoControl} aria-pressed={vista==='cuadricula'} aria-label="Ver cuadrícula" onClick={() => setVista('cuadricula')}><Icono nombre="LayoutGrid" tamano={18} /></button><button type="button" className={css.videoControl} aria-pressed={vista==='tabla'} aria-label="Ver tabla" onClick={() => setVista('tabla')}><Icono nombre="LayoutList" tamano={18} /></button></div> : null}
      </div>
      {verFiltros ? <div id="filtros-videos" className={css.chips} role="group" aria-label={T.filtros}>
        {vendiendo ? <ChipFiltro activo={filtros.vendiendoAhora} conteo={vendiendo.size} alCambiar={a => cambiar({ vendiendoAhora:a })}>{T.vendiendoAhora}</ChipFiltro> : null}
        <ChipFiltro activo={filtros.soloConVentas} conteo={resumen.conVentas} alCambiar={a => cambiar({ soloConVentas:a })}>{T.soloConVentas}</ChipFiltro>
        <ChipFiltro activo={filtros.reembolsoAlto} conteo={reembolsoAltos} alCambiar={a => cambiar({ reembolsoAlto:a })}>{T.reembolsoAlto}</ChipFiltro>
      </div> : null}
      {items ? <p className={css.videoConteo} aria-live="polite">{hayFiltros ? `${visibles.length} de ${videos.datos?.total ?? items.length} videos` : `${videos.datos?.total ?? items.length} videos`}<span>{rango === 'todo' ? 'Todo el historial' : T.rangos[rango]}</span></p> : null}
      <div className={cx(videos.refrescando && css.refrescando)}>{cuerpo}</div>
    </>
  );
}

/**
 * #/videos. Abre en «Con ventas» (la galería de siempre). Con el catálogo del hub, las pestañas llevan a «Todos»
 * (?segmento=todos). Si el hub anuncia el catálogo pero responde 404, se queda en «Con ventas» sin pestañas: el 404 se
 * lee de la misma consulta de «Todos» (sin pedirla), así que sigue valiendo al volver a la pantalla.
 */
export function PantallaVideos(): ReactElement {
  const sesion = useSesion();
  const [segmento] = useParametro('segmento');
  const [lista, setLista] = useState(false);
  const sondeo = useConsulta('catalogo_videos', PARAMS_CATALOGO, { activa: false });
  const sinCatalogo = !sondeo.datos && sondeo.error?.codigo === 'no_encontrado';
  const conCatalogo = sesion.datos?.capacidades.catalogo_videos === true;
  const vista = vistaVideos({ segmento, conCatalogo, sinCatalogo, sesionCargando: !sesion.datos && !sesion.error });
  return (
    <Pantalla titulo={T.titulo} lista={vista !== 'espera' && lista}>
      <div className={cx(css.pantalla)}>
        <CabeceraVideos />
        {conCatalogo && !sinCatalogo ? <PestanasVideos activa={vista === 'catalogo' ? 'todos' : 'ventas'} /> : null}
        {vista === 'catalogo' ? <VistaCatalogo alListo={setLista} />
          : vista === 'espera' ? <CargaRejilla />
            : <VistaConVentas alListo={setLista} />}
      </div>
    </Pantalla>
  );
}
