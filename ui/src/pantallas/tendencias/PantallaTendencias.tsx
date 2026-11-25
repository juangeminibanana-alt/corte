import { useEffect, useState, type ReactNode } from 'react';
import { navegar, Pantalla, usePlataforma, useRuta } from '@/app';
import { Boton, EncabezadoPantalla, Icono } from '@/componentes';
import { abrirExterno, copiarTexto } from '@/plataforma';
import { EnlaceConexion } from '../../nube/EnlaceConexion';
import { esNube, ORIGEN_CORTE, origenNube } from '../../nube/entorno';
import { Conexion } from './Conexion';
import { GaleriaVideos } from './GaleriaVideos';
import { cargarHashtags, cargarVideos, cargarVideosEnTendencia, ErrorTendencias, mercadoVideos, periodos, rutaApi,
  rutaTendencias, rutaVideosEnTendencia, seleccionTendencias, type Hashtag, type Lista, type Seleccion } from './servicio';
import css from './tendencias.module.css';

const cifras = new Intl.NumberFormat('es-MX');
const nombresPaises = new Intl.DisplayNames(['es-MX'], { type: 'region' });
const cifrasCortas = new Intl.NumberFormat('es-MX', { notation: 'compact', maximumFractionDigits: 1 });
const conexion = '/conexion/tendencias';

function ConexionAnunciante() {
  const plataforma = usePlataforma();
  const [aviso, avisar] = useState('');
  const [mostrarEnlace, verEnlace] = useState(false);
  if (plataforma === 'navegador') return <EnlaceConexion destino="tendencias" nombre="la conexión de tendencias">
    <a href={conexion}>Conectar cuenta de anunciante</a>
  </EnlaceConexion>;
  const url = (esNube() ? origenNube() : ORIGEN_CORTE) + conexion;
  return <div className={css.conexion}>
    {plataforma === 'android' && <Boton variante="primario" iconoFinal="ExternalLink" alPulsar={async () => {
      if (!await abrirExterno(url)) { verEnlace(true); avisar('No se pudo abrir el navegador.'); }
    }}>Conectar cuenta de anunciante</Boton>}
    {(plataforma !== 'android' || mostrarEnlace) && <>
      <p>Abre este enlace en tu navegador para conectar la cuenta de anunciante.</p>
      <code>{url}</code>
    </>}
    <Boton variante={plataforma === 'android' ? 'fantasma' : 'secundario'} icono="Copy" alPulsar={async () => {
      if (await copiarTexto(url)) avisar('Enlace copiado.');
      else { verEnlace(true); avisar('Puedes copiar la dirección que aparece arriba.'); }
    }}>Copiar enlace de conexión</Boton>
    {aviso && <span role="status">{aviso}</span>}
  </div>;
}

const intervaloRanking = 300_000;
const erroresDeConexion = ['tendencias_sin_configurar', 'sin_permiso_tiktok', 'reautorizar_tiktok', 'configuracion_pendiente', 'conexion_tendencias_pendiente', 'anunciante_pendiente'];

function Consulta<T>({ ruta, cargar, cargando, refrescar = false, children }: {
  ruta: string; cargar: (ruta: string, signal: AbortSignal) => Promise<Lista<T>>;
  cargando: string; refrescar?: boolean; children: (items: T[], actualizado?: number) => ReactNode;
}) {
  const [lista, guardar] = useState<Lista<T> | null>(null);
  const [error, informarError] = useState<ErrorTendencias | null>(null);
  const [intento, reintentar] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    let enCurso = false;
    let siguiente = 0;
    let intervalo = intervaloRanking;
    let timer: number | undefined;
    let automatico = refrescar;
    const consultar = async () => {
      if (enCurso || ctrl.signal.aborted) return;
      enCurso = true;
      window.clearTimeout(timer);
      try {
        const datos = await cargar(ruta, ctrl.signal);
        if (!ctrl.signal.aborted) {
          intervalo = Math.max(intervaloRanking, Math.min((datos.refrescar_en_s ?? 300) * 1000, 86_400_000));
          guardar(datos);
          informarError(null);
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        const fallo = e instanceof ErrorTendencias ? e : new ErrorTendencias('Sin conexión con CUTGC', 'Revisa tu conexión y vuelve a intentarlo.');
        if (erroresDeConexion.includes(fallo.codigo) || fallo.codigo === 'sesion_invalida') {
          guardar(null);
          automatico = false;
        }
        informarError(fallo);
      } finally {
        enCurso = false;
        siguiente = Date.now() + intervalo;
        if (automatico && !ctrl.signal.aborted && !document.hidden) timer = window.setTimeout(alVolver, intervalo);
      }
    };
    const alVolver = () => {
      window.clearTimeout(timer);
      if (document.hidden || enCurso || !automatico || navigator.onLine === false) return;
      const falta = siguiente - Date.now();
      if (falta <= 0) void consultar();
      else timer = window.setTimeout(alVolver, falta);
    };
    if (refrescar) {
      document.addEventListener('visibilitychange', alVolver);
      window.addEventListener('online', alVolver);
    }
    if (!refrescar || !document.hidden) void consultar();
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('online', alVolver);
    };
  }, [ruta, cargar, refrescar, intento]);
  return <>
    {!lista && !error && <p className={css.estado} role="status">{cargando}</p>}
    {error && <section className={css.estado}>
      <div role="alert"><h2>{error.titulo}</h2><p>{error.message}</p></div>
      {lista && <p>Sigues viendo la consulta anterior.</p>}
      {erroresDeConexion.includes(error.codigo) && <ConexionAnunciante />}
      <Boton icono="RefreshCw" alPulsar={() => { informarError(null); reintentar(n => n + 1); }}>Volver a consultar</Boton>
    </section>}
    {lista && children(lista.items, lista.actualizado_at)}
  </>;
}

function Cifra({ valor }: { valor: number | null }) {
  if (valor === null) return <span aria-label="Sin dato">—</span>;
  return <span title={cifras.format(valor)} aria-label={cifras.format(valor)}>
    <span className={css.cifraLarga}>{cifras.format(valor)}</span><span className={css.cifraCorta}>{cifrasCortas.format(valor)}</span>
  </span>;
}

const nombreHashtag = (nombre: string) => nombre.startsWith('#') ? nombre : '#' + nombre;

function Ranking({ items, s }: { items: Hashtag[]; s: Seleccion }) {
  if (!items.length) return <p className={css.estado} role="status">TikTok no devolvió hashtags para este país y período.</p>;
  return <div className={css.tabla}>
    <table><caption className={css.soloLectores}>Ranking de hashtags en {nombresPaises.of(s.pais)}</caption>
      <thead><tr><th scope="col">Puesto</th><th scope="col">Hashtag</th><th scope="col">Publicaciones</th><th scope="col">Vistas</th></tr></thead>
      <tbody>{items.map(h => <tr key={h.id}>
        <td>{h.puesto ?? '—'}</td><th scope="row"><a href={'#' + rutaTendencias(s, { id: h.id, mercado: null })}>
          {nombreHashtag(h.nombre)} <Icono nombre="ChevronRight" tamano={16} /></a></th>
        <td><Cifra valor={h.publicaciones} /></td><td><Cifra valor={h.vistas} /></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function Detalle({ s, item }: { s: Seleccion; item: Hashtag }) {
  const mercado = mercadoVideos(s, item);
  const ruta = mercado ? rutaApi(mercado, s.dias, item.id) : null;
  return <section className={css.detalle}>
    <h2>Videos de {nombreHashtag(item.nombre)}</h2>
    {item.paises.length > 0 && <label className={css.campo}>País de los videos
      <select value={mercado ?? ''} onChange={e => navegar(rutaTendencias(s, { mercado: e.target.value }))}>
        {!mercado && <option value="" disabled>Selecciona un país</option>}
        {item.paises.map(p => <option value={p} key={p}>{nombresPaises.of(p)}</option>)}
      </select></label>}
    {!ruta ? <p className={css.estado} role="status">{item.paises.length === 0 ?
      'TikTok no indicó ningún país disponible para los videos de este hashtag.' :
      nombresPaises.of(s.pais) + ' no figura entre los países disponibles para este hashtag. Elige uno para ver sus videos.'}</p> :
      <Consulta key={ruta} ruta={ruta} cargar={cargarVideos} cargando="Consultando videos…">{items => <GaleriaVideos items={items} />}</Consulta>}
  </section>;
}

export function PantallaTendencias() {
  const { consulta } = useRuta();
  const plataforma = usePlataforma();
  const s = seleccionTendencias(consulta);
  const ruta = s.vista === 'videos' ? rutaVideosEnTendencia(s) : rutaApi(s.pais, s.dias);
  const cambiar = (cambios: Partial<Seleccion>) => navegar(rutaTendencias(s, { ...cambios, id: null, mercado: null }));
  if (consulta.get('conexion') === '1') return <Pantalla titulo="Conexión de tendencias" lista><div className={css.vista}>
    <EncabezadoPantalla titulo="Conexión de tendencias" />
    {plataforma === 'navegador' ? <Conexion /> : <ConexionAnunciante />}
  </div></Pantalla>;
  return <Pantalla titulo="Tendencias" lista>
    <div className={css.vista}>
      <EncabezadoPantalla titulo="Tendencias" />
      <div className={css.herramientas}>
      <nav className={css.modoselector} aria-label="Explorar tendencias">
        {(['videos', 'hashtags'] as const).map(vista => <a key={vista}
          href={'#' + rutaTendencias(s, { vista, id: null, mercado: null })} aria-current={s.vista === vista ? 'page' : undefined}>
          {vista === 'videos' ? 'Videos' : 'Hashtags'}
        </a>)}
      </nav>
      <details className={css.opciones}><summary><Icono nombre="Settings" tamano={16} /> Filtros</summary><div className={css.filtros}>
        <label className={css.campo}>País del ranking<select value={s.pais} onChange={e => cambiar({ pais: e.target.value === 'US' ? 'US' : 'MX' })}>
          <option value="MX">México</option><option value="US">Estados Unidos</option>
        </select></label>
        <label className={css.campo}>Período<select value={s.dias} onChange={e => {
          const dias = periodos.find(d => d === e.target.value);
          if (dias) cambiar({ dias });
        }}>{periodos.map(d => <option key={d} value={d}>{d === '1' ? 'Último día' : 'Últimos ' + d + ' días'}</option>)}</select></label>
      </div>
        {s.vista === 'videos' && <p className={css.metodo}>CUTGC reúne videos de hasta 10 hashtags populares de TikTok Discovery. Los ordena por su mejor puesto entre esos hashtags.</p>}
      </details></div>
      {s.id && <div><a href={'#' + rutaTendencias(s, { id: null, mercado: null })}><Icono nombre="ArrowLeft" tamano={16} /> Volver al ranking</a></div>}
      {s.vista === 'videos' ? <section className={css.detalle}>
        <h2>Videos en {nombresPaises.of(s.pais)}</h2>
        <Consulta key={ruta} ruta={ruta} cargar={cargarVideosEnTendencia} cargando="Consultando videos en tendencia…" refrescar>
          {(items, actualizado) => <>
            <div className={css.contexto}><span>{s.dias === '1' ? 'Último día' : 'Últimos ' + s.dias + ' días'}</span>
              {actualizado != null && <span>Ranking consultado {new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' }).format(actualizado * 1000)}</span>}
            </div>
            <GaleriaVideos items={items} version={actualizado} tendencias />
          </>}
        </Consulta>
      </section> : <Consulta key={ruta} ruta={ruta} cargar={cargarHashtags} cargando="Consultando hashtags…">{items => {
        if (!s.id) return <Ranking s={s} items={items} />;
        const hashtag = items.find(h => h.id === s.id);
        return hashtag ? <Detalle s={s} item={hashtag} /> : <p className={css.estado} role="status">Este hashtag ya no aparece en el ranking seleccionado.</p>;
      }}</Consulta>}
    </div>
  </Pantalla>;
}
