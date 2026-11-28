import { useEffect, useState } from 'react';
import { Pantalla } from '@/app';
import { Boton, EncabezadoPantalla, Hoja, Icono } from '@/componentes';
import {
  abrirPanelTikTokAds, abrirPromocionarTikTok, abrirPublicacionTikTok, copiarTexto,
  enlacePublicacionTikTok, esAndroid, registrarAtras,
} from '@/plataforma';
import { EstadoCuenta } from '../feed/InicioFeed';
import { useFeedCuenta } from '../feed/useFeedCuenta';
import css from './pauta.module.css';

type Publicacion = { id: string; titulo: string; enlace: string | null };

function HerramientasPauta({ video, enHoja }: { video?: Publicacion; enHoja?: boolean }) {
  const [error, setError] = useState('');
  const [copiado, setCopiado] = useState(false);
  const [errorCopia, setErrorCopia] = useState(false);
  const url = video && enlacePublicacionTikTok(video.id, video.enlace);
  const desdePublicacion = !!(video && url && esAndroid());
  const Titulo = enHoja ? 'h3' : 'h2';

  async function abrir(accion: () => Promise<boolean>, destino: string) {
    setError('');
    try { if (await accion()) return; } catch { /* El navegador puede rechazar la apertura. */ }
    setError('No pudimos abrir ' + destino + '. Vuelve a intentarlo.');
  }

  async function copiar() {
    if (!url) return;
    let correcto = false;
    try { correcto = await copiarTexto(url); } catch { /* Ofrecer copia manual. */ }
    setCopiado(correcto);
    setErrorCopia(!correcto);
  }

  return <div className={css.opciones}>
    {video && url && <div className={css.publicacion}>
      <span className={css.rotulo}>Video seleccionado</span>
      <strong>{video.titulo}</strong>
      <div className={css.referencia}>
        <span>ID {video.id}</span>
        <button type="button" onClick={() => void copiar()}><Icono nombre="Copy" tamano={16} />Copiar enlace</button>
      </div>
      {copiado && <span role="status">Enlace copiado.</span>}
      {errorCopia && <label>Copia el enlace del video<input readOnly value={url} onFocus={e => e.currentTarget.select()} /></label>}
    </div>}
    <section>
      <Titulo><Icono nombre="Flame" tamano={20} />Promocionar</Titulo>
      <p>{desdePublicacion ? 'Abre este video en TikTok, toca los tres puntos y elige Promocionar.'
        : video ? 'Entra con tu cuenta de creador y selecciona este video en Promocionar.'
          : 'Elige un video de tu cuenta de creador o consulta los resultados de tus promociones.'}{' '}
        Revisa el objetivo, el presupuesto y la duración antes de confirmar el pago en TikTok.</p>
      <div className={css.acciones}>
        {desdePublicacion && video && <Boton variante="primario" iconoFinal="ExternalLink"
          alPulsar={() => void abrir(() => abrirPublicacionTikTok(video.id, url), 'el video en TikTok')}>Abrir video en TikTok</Boton>}
        <Boton variante={desdePublicacion ? 'fantasma' : 'primario'} iconoFinal="ExternalLink"
          alPulsar={() => void abrir(abrirPromocionarTikTok, 'Promocionar')}>{desdePublicacion ? 'Elegir video en la web' : 'Abrir Promocionar'}</Boton>
      </div>
    </section>
    <section>
      <Titulo><Icono nombre="ChartColumn" tamano={20} />TikTok Ads Manager</Titulo>
      <p>{video ? 'Para usar esta publicación en una campaña, elige Spark Ads con una cuenta vinculada o con el código de autorización del video.'
        : 'Abre tu cuenta publicitaria para consultar campañas, inversión y resultados.'}</p>
      <Boton variante="secundario" iconoFinal="ExternalLink" alPulsar={() => void abrir(abrirPanelTikTokAds, 'TikTok Ads Manager')}>Abrir Ads Manager</Boton>
    </section>
    {error && <p role="alert" className={css.error}>{error}</p>}
  </div>;
}

export function PautaVideo({ video, cerrar }: { video: Publicacion; cerrar: () => void }) {
  useEffect(() => registrarAtras(() => { cerrar(); return true; }), [cerrar]);
  return <Hoja abierta titulo="Pautar video" alCerrar={cerrar} anclas={[0.92, 0.92]}>
    <HerramientasPauta video={video} enHoja />
  </Hoja>;
}

export function PantallaPublicidad() {
  const { datos, actualizar } = useFeedCuenta();
  const [id, seleccionar] = useState('');
  const videos = datos.estado === 'listo' ? datos.videos : [];
  const seleccionado = videos.find(v => v.content_id === id);
  return <Pantalla titulo="Publicidad en TikTok" lista className={css.pantalla!}>
    <EncabezadoPantalla titulo="Publicidad en TikTok" volver={{ a: '/crear', etiqueta: 'Contenido' }} />
    {videos.length ? <label className={css.selector}>Seleccionar uno de mis videos
      <select value={seleccionado?.content_id ?? ''} onChange={e => seleccionar(e.currentTarget.value)}>
        <option value="">Sin seleccionar</option>
        {videos.map(v => <option key={v.content_id} value={v.content_id}>{v.descripcion?.trim() || 'Video ' + v.content_id}</option>)}
      </select>
    </label> : <EstadoCuenta datos={datos} actualizar={actualizar} />}
    <HerramientasPauta key={seleccionado?.content_id ?? ''}
      {...(seleccionado ? { video: { id: seleccionado.content_id, titulo: seleccionado.descripcion?.trim() || 'Video publicado', enlace: seleccionado.enlace } } : {})} />
  </Pantalla>;
}
