/**
 * @/raiz · marco por plataforma (BUILD_SPEC §8.4, 01 §3.2–3.4, 02 §5 y §7.7–7.9, lienzos Main.png y MovilInicio.png):
 * - Windows (y el navegador de desarrollo): barra lateral de 248 en expandida/amplia, riel de 80 en media y barra
 *   inferior si la ventana es compacta. El encabezado de cada pantalla (EncabezadoPantalla) es pegajoso y pasa a vidrio
 *   con el scroll de la página, que es el de la ventana.
 * - Android: barra inferior y, en #/ventas · #/videos · #/productos, el segmentado Resumen · Videos · Productos.
 * - Arriba del contenido, el banner único; en Android además la franja de demostración y la del indicador de sync.
 * - Rutas con reglas de arranque (§8.6) y, encima de todo, la paleta Ctrl+K, el panel '?' y DialogoReautorizar.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useConexionPc, useSesion, useSync } from '@/datos';
import { Icono } from '@/componentes';
import { esNube } from '../nube/entorno';
import { useCapacidades, useClaseAncho, usePlataforma } from '../app/entornoUi';
import { almacen, modoDemo } from '../app/entorno';
import { esCampo } from '../app/atajos';
import { LimiteError } from '../app/LimiteError';
import { fijarParametro, navegar, useRuta } from '../app/navegacion';
import { EsqueletoPantalla, VistaRuta, type Cargadores } from '../app/rutas';
import { resolverRuta } from '../app/tablaRutas';
import { cx } from '../app/clases';
import { decidirArranque, esRaiz } from './arranque';
import { Banner } from './Banner';
import { elegirBanner, type AccionBanner } from './banners';
import { BarraInferior } from './BarraInferior';
import { CabeceraChat } from './CabeceraChat';
import { BarraLateral, insigniasNav } from './BarraLateral';
import { abrirPaleta, cerrarAtajos, cerrarPaleta, usePaletaAbierta, useAtajosAbiertos } from './capasGlobales';
import { Firma } from './Logo';
import { useAhora, useTrabajo } from './datosMarco';
import { CUENTA, DESTINOS, destinoActivo, modoNav, segmentoVentas } from './destinos';
import {
  anclarRelojDemo, useAperturasPaleta, useAtajosGlobales, useAtrasAndroid, useDeshacerGlobal, useNotificaciones,
  useSincronizarConAviso,
} from './globales';
import { IndicadorSync } from './IndicadorSync';
import { Paleta } from './Paleta';
import { accionesPaleta, type ResultadoPaleta } from './busqueda';
import { PanelAtajos } from './PanelAtajos';
import { DialogoReautorizarPerezoso } from './Reautorizar';
import { SegmentadoVentas } from './SegmentadoVentas';
import { T } from './textos';
import css from './Marco.module.css';

const CLAVE_DESCARTES = 'corte.banners';

function leerDescartes(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(almacen.leer(CLAVE_DESCARTES) ?? '{}');
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return {};
    const salida: Record<string, number> = {};
    for (const [k, t] of Object.entries(v)) if (typeof t === 'number') salida[k] = t;
    return salida;
  } catch {
    return {};
  }
}

/** WebView informa el IME mediante MainActivity.inyectarEntorno y los Android anteriores reducen el viewport. */
function useTecladoAbierto(activo: boolean): boolean {
  const [abierto, setAbierto] = useState(false);
  useEffect(() => {
    if (!activo) return;
    const raiz = document.documentElement;
    const viewport = window.visualViewport;
    let ancho = window.innerWidth;
    let altoSinTeclado = window.innerHeight;
    let turno = 0;
    const revisar = (): void => {
      const editando = esCampo(document.activeElement);
      if (!editando || ancho !== window.innerWidth) {
        ancho = window.innerWidth;
        altoSinTeclado = window.innerHeight;
      }
      const ime = parseFloat(raiz.style.getPropertyValue('--native-ime')) || 0;
      const altoVisible = viewport ? viewport.height * viewport.scale : window.innerHeight;
      // El umbral descarta cambios pequeños de barras del sistema en WebViews sin WindowInsets.Type.ime().
      setAbierto(editando && (ime > 0 || altoSinTeclado - altoVisible > 100));
    };
    const programar = (): void => {
      cancelAnimationFrame(turno);
      turno = requestAnimationFrame(revisar);
    };
    const entorno = new MutationObserver(programar);
    entorno.observe(raiz, { attributes: true, attributeFilter: ['style'] });
    revisar();
    window.addEventListener('resize', programar);
    viewport?.addEventListener('resize', programar);
    document.addEventListener('focusin', programar);
    document.addEventListener('focusout', programar);
    return () => {
      entorno.disconnect();
      cancelAnimationFrame(turno);
      window.removeEventListener('resize', programar);
      viewport?.removeEventListener('resize', programar);
      document.removeEventListener('focusin', programar);
      document.removeEventListener('focusout', programar);
    };
  }, [activo]);
  return activo && abierto;
}

export function Marco(p: { cargadores?: Cargadores; cargadoresReautorizar?: Cargadores }): ReactElement {
  const r = useRuta();
  const plataforma = usePlataforma();
  const clase = useClaseAncho();
  const sesion = useSesion();
  const conexionPc = useConexionPc();
  const capacidades = useCapacidades();
  const sync = useSync();
  // Reloj de la demostración: se ancla antes de leer «ahora» y de pintar la primera pantalla (solo en dev:demo).
  const demoNavegador = modoDemo();
  const relojListo =
    !demoNavegador ||
    anclarRelojDemo(sesion.datos) ||
    sesion.error !== null ||
    (sesion.datos !== undefined && sesion.datos.datos.ultima_sync_ok_at === null && sesion.datos.sync.iniciada_at === null);
  const ahora = useAhora();
  const android = plataforma === 'android';
  const principal = useRef<HTMLElement>(null);
  const [cabeceraChat, montarCabeceraChat] = useState<HTMLDivElement | null>(null);

  // ---------------------------------------------------------------- arranque (§8.6)
  const enRaiz = esRaiz(r.ruta);
  const decision = esNube() ? 'inicio' : decidirArranque({ plataforma, sesion: sesion.datos, sesionFallo: sesion.error !== null, conexionPc });
  const consultaActual = r.consulta.toString();
  useEffect(() => {
    if (!enRaiz || decision === 'esperar') return;
    const destino = decision === 'bienvenida' ? '/bienvenida' : '/inicio';
    navegar(consultaActual ? `${destino}?${consultaActual}` : destino, { reemplazar: true });
  }, [enRaiz, decision, consultaActual]);

  // ---------------------------------------------------------------- navegación
  const def = resolverRuta(r.ruta).def;
  const completa = !!def?.completa;
  const enChat = def?.patron === '/chat';
  const detalleMuestra = def?.patron === '/muestras/m/:id';
  const enFeed = r.ruta === '/inicio' && r.consulta.has('video');
  const modo = enRaiz || enFeed ? 'ninguna' : modoNav({ plataforma, clase, completa, detalleMuestra });
  const inferior = modo === 'inferior';
  const activo = destinoActivo(r.ruta);
  const padre = activo === CUENTA.id ? CUENTA : DESTINOS.find(d => d.id === activo);
  const teclado = useTecladoAbierto(android && inferior);
  const segmento = segmentoVentas(r.ruta);
  const demo = !esNube() && (demoNavegador || sesion.datos?.modo === 'demo');

  const trabajo = useTrabajo(!completa && !enRaiz);
  const insignias = insigniasNav(trabajo.conteos);

  // ---------------------------------------------------------------- banner único
  const [descartes, setDescartes] = useState<Record<string, number>>(leerDescartes);
  const banner = completa || enRaiz || enFeed
    ? null
    : elegirBanner({
        plataforma,
        nube: esNube(),
        sesion: sesion.datos,
        conexionPc,
        copiaAt: sesion.copia_at,
        pendientes: trabajo.pendientes,
        ahora,
        descartados: descartes,
      });
  const sincronizar = useSincronizarConAviso();
  const deshacer = useDeshacerGlobal();
  const alAccionBanner = (a: AccionBanner): void => {
    if (a.tipo === 'reautorizar') fijarParametro('reautorizar', '1');
    else if (a.tipo === 'navegar') navegar(a.a);
    else if (a.tipo === 'sincronizar') sincronizar();
    else fijarParametro('mensaje', `t:${a.tienda_key}`);
  };
  const descartar = (id: string): void => {
    const nuevos = { ...descartes, [id]: ahora };
    setDescartes(nuevos);
    almacen.escribir(CLAVE_DESCARTES, JSON.stringify(nuevos));
  };

  // ---------------------------------------------------------------- capas y comportamientos globales
  const paletaAbierta = usePaletaAbierta();
  const atajosAbiertos = useAtajosAbiertos();
  useAtajosGlobales({ sincronizar, deshacer });
  useAperturasPaleta();
  useAtrasAndroid(plataforma, paletaAbierta);
  useNotificaciones(!enRaiz && (sesion.datos?.datos.hay_datos ?? android));

  const acciones = accionesPaleta({ android, nube: esNube(), puedeSincronizar: sync.puede, puedeReautorizar: capacidades.auth });
  const elegir = (res: ResultadoPaleta): void => {
    cerrarPaleta();
    const d = res.destino;
    if (d.tipo === 'ruta') {
      navegar(d.a);
      return;
    }
    switch (d.accion) {
      case 'chat':
        navegar('/chat');
        break;
      case 'sincronizar':
        sincronizar();
        break;
      case 'plan':
        navegar('/muestras/plan');
        break;
      case 'avisar':
        navegar('/muestras/avisos');
        break;
      case 'sesion':
        navegar('/muestras/sesion');
        break;
      case 'emparejar':
        navegar(android ? '/emparejar' : '/ajustes/celular');
        break;
      case 'reautorizar':
        fijarParametro('reautorizar', '1');
        break;
      case 'ventas':
        navegar('/ventas');
        break;
    }
  };

  const listo = !enRaiz && relojListo;
  const claveVista = def ? `${def.modulo}#${def.exporta}` : r.ruta;
  return (
    <div className={cx(css.marco, css[modo], android && css.android)} data-nav={modo} data-feed={enFeed ? '' : undefined} data-chat={enChat ? '' : undefined} data-teclado={teclado ? '' : undefined} data-plataforma={android ? 'android' : 'windows'}>
      <a
        href="#contenido"
        className={css.saltar}
        onClick={(e) => {
          e.preventDefault();
          principal.current?.focus();
        }}
      >
        {T.saltar}
      </a>
      {modo === 'lateral' || modo === 'riel' ? (
        <BarraLateral modo={modo} activo={activo} insignias={insignias} demo={demo} android={android} ruta={r.ruta} />
      ) : null}

      <div className={css.columna}>
        {!completa && !enRaiz && !enFeed ? (
          <header className={css.cabecera}>
            {enChat ? <div ref={montarCabeceraChat} className={css.cabeceraConversacion} /> :
              padre && padre.a !== r.ruta ? <a className={css.volverSeccion} href={'#' + padre.a}>
                <ChevronLeft size={18} aria-hidden="true" />{padre.etiqueta}
              </a> : <a href="#/inicio" className={css.marcaMovil} aria-label="CUTGC · Hoy"><Firma alto={19} /></a>}
            <button type="button" className={css.buscar} onClick={() => abrirPaleta()} aria-label="Buscar en CUTGC">
              <Icono nombre="Search" tamano={20} /><span>Buscar en CUTGC</span>{!android && <kbd>Ctrl K</kbd>}
            </button>
            {inferior && <a href={'#' + CUENTA.a} aria-label={CUENTA.etiqueta} title={CUENTA.etiqueta}
              aria-current={activo === CUENTA.id ? 'page' : undefined} className={css.cuenta}>
              <CUENTA.icono size={21} aria-hidden="true" />
            </a>}
          </header>
        ) : null}
        <main id="contenido" ref={principal} tabIndex={-1} className={css.contenido} data-completa={completa ? '' : undefined}>
          <div className={css.lienzo}>
            {(inferior || (android && modo !== 'ninguna')) && (demo || banner || segmento) ? (
              <div className={css.superior}>
                {demo ? (
                  <p className={css.franjaDemo}>
                    <span className={css.franjaDemoPunto} aria-hidden="true" />
                    {T.demo}
                  </p>
                ) : null}
                {banner ? <Banner banner={banner} alAccion={alAccionBanner} alDescartar={() => descartar(banner.id)} franja /> : null}
                {segmento ? <SegmentadoVentas valor={segmento} compacto /> : null}
              </div>
            ) : banner ? (
              <Banner banner={banner} alAccion={alAccionBanner} alDescartar={() => descartar(banner.id)} className={cx(css.bannerWin)} />
            ) : null}
            {segmento && !inferior && !android ? <SegmentadoVentas valor={segmento} /> : null}
            {!completa && !enFeed && inferior ? (
              <div className={css.indicador}>
                <IndicadorSync variante="franja" android={android} />
              </div>
            ) : null}
            {['/productos', '/muestras', '/muestras/todas', '/tiendas'].includes(r.ruta) && (
              <nav className={css.seccionesCatalogo} aria-label="Secciones del catálogo">
                {[['/productos', 'Prendas'], ['/muestras', 'Muestras'], ['/tiendas', 'Tiendas']].map(([a, texto]) =>
                  <a key={a} href={'#' + a} aria-current={a === r.ruta || (a === '/muestras' && r.ruta === '/muestras/todas') ? 'page' : undefined}>{texto}</a>)}
              </nav>
            )}
            <CabeceraChat.Provider value={enChat ? cabeceraChat : null}><LimiteError key={claveVista} seccion={def?.titulo ?? T.inicio}>
              {listo ? <VistaRuta ruta={r} {...(p.cargadores ? { cargadores: p.cargadores } : {})} /> : enRaiz ? <div className={css.arranque} aria-busy="true" /> : <EsqueletoPantalla />}
            </LimiteError></CabeceraChat.Provider>
          </div>
        </main>
      </div>

      {inferior ? <BarraInferior activo={activo} insignias={insignias} oculta={teclado} /> : null}

      <Paleta abierta={paletaAbierta} completa={inferior || android} acciones={acciones} alCerrar={cerrarPaleta} alElegir={elegir} />
      <PanelAtajos abierto={atajosAbiertos} alCerrar={cerrarAtajos} />
      <DialogoReautorizarPerezoso {...(p.cargadoresReautorizar ? { cargadores: p.cargadoresReautorizar } : {})} />
    </div>
  );
}
