import { useEffect, useState } from 'react';
import { Boton, Modal } from '@/componentes';
import { abrirExterno } from '@/plataforma';
import { fetchCorte } from '../../nube/servicio';
import { Seccion } from './FichaCompleta';
import css from './evidencia.module.css';

type FotoVendedor = { etiqueta: string; tipo: 'galeria' | 'variante' | 'descripcion' | 'guia'; url: string };
type Variante = { sku_id?: string; opciones?: Record<string, string>; stock_declarado?: number; precio?: { venta?: string; lista?: string; moneda?: string } };
type Ficha = {
  producto_id: string; estado: 'disponible' | 'verificacion_requerida' | 'no_disponible' | 'sin_datos';
  url: string; consultado_at: number; descripcion?: string; actualizacion?: string;
  categorias?: string[];
  precio?: { venta_publicada?: string; lista_publicada?: string; minimo?: string; maximo?: string; moneda?: string };
  valoracion_producto?: { promedio?: number; cantidad?: number };
  especificaciones?: { nombre: string; valor: string }[];
  opciones_venta?: { nombre: string; valores: string[]; total_valores?: number }[];
  variantes_venta?: Variante[]; secciones_parciales?: Record<string, { incluidos: number; total: number }>;
  fotos?: FotoVendedor[];
};

function Variantes({ filas }: { filas: Variante[] }) {
  const [pagina, setPagina] = useState(0);
  const inicio = pagina * 25;
  return <details className={css.variantes}><summary>Ver {filas.length} variantes de venta</summary>
    <div className={css.tabla}><table><caption>Variantes publicadas por el vendedor</caption>
      <thead><tr><th scope="col">Variante</th><th scope="col">SKU</th><th scope="col">Existencias</th><th scope="col">Precio</th></tr></thead>
      <tbody>{filas.slice(inicio, inicio + 25).map((s, i) => <tr key={i}><th scope="row">{Object.values(s.opciones ?? {}).join(' · ') || 'Sin especificar'}</th>
        <td>{s.sku_id ?? '—'}</td><td>{s.stock_declarado ?? '—'}</td>
        <td>{s.precio?.venta || s.precio?.lista ? [s.precio.venta || s.precio.lista, s.precio.moneda].filter(Boolean).join(' ') : '—'}</td></tr>)}</tbody></table></div>
    {filas.length > 25 && <nav className={css.paginacion} aria-label="Páginas de variantes">
      <Boton variante="fantasma" tamano="sm" deshabilitado={!pagina} alPulsar={() => setPagina(n => n - 1)}>Anteriores</Boton>
      <span aria-live="polite">{inicio + 1}–{Math.min(inicio + 25, filas.length)} de {filas.length}</span>
      <Boton variante="fantasma" tamano="sm" deshabilitado={inicio + 25 >= filas.length} alPulsar={() => setPagina(n => n + 1)}>Siguientes</Boton>
    </nav>}
  </details>;
}

export function PublicacionVendedor({ id }: { id: string }) {
  const [consulta, setConsulta] = useState(0);
  const [ficha, setFicha] = useState<Ficha | null>(null);
  const [fallo, setFallo] = useState(false);
  const [foto, setFoto] = useState<FotoVendedor | null>(null);
  const [limiteFotos, setLimiteFotos] = useState(12);
  useEffect(() => {
    const abortar = new AbortController();
    setFicha(null); setFallo(false); setFoto(null); setLimiteFotos(12);
    void (async () => {
      const r = await fetchCorte('/api/productos/' + encodeURIComponent(id) + '/vendedor',
        { signal: abortar.signal, cache: 'no-store' });
      if (!r.ok) throw new Error('Consulta fallida');
      const d: Ficha = await r.json();
      if (d.producto_id !== id || !['disponible', 'verificacion_requerida', 'no_disponible', 'sin_datos'].includes(d.estado)) {
        throw new Error('La fuente no confirmó el producto.');
      }
      if (!abortar.signal.aborted) setFicha(d);
    })().catch(() => { if (!abortar.signal.aborted) setFallo(true); });
    return () => abortar.abort();
  }, [id, consulta]);
  const base = 'https://shop.tiktok.com/mx/pdp/' + encodeURIComponent(id);
  const fotos = (ficha?.fotos ?? []).filter(f => f.url.startsWith('/img/e/' + id + '-'));
  const precio = ficha?.precio;
  return <Seccion titulo="Ficha del vendedor">
    <div className={css.bloque}>
      {ficha?.estado === 'disponible' ? <>
        {ficha.descripcion && <p className={css.descripcion}>{ficha.descripcion}</p>}
        <dl className={css.atributos}>
          {!!ficha.categorias?.length && <div><dt>Categoría</dt><dd>{ficha.categorias.join(' › ')}</dd></div>}
          {precio?.venta_publicada && <div><dt>Precio publicado</dt><dd>{precio.venta_publicada} {precio.moneda}</dd></div>}
          {precio?.lista_publicada && <div><dt>Precio de lista</dt><dd>{precio.lista_publicada} {precio.moneda}</dd></div>}
          {ficha.valoracion_producto?.promedio != null && <div><dt>Valoración</dt><dd>{ficha.valoracion_producto.promedio} de 5</dd></div>}
          {ficha.valoracion_producto?.cantidad != null && <div><dt>Reseñas publicadas</dt><dd>{ficha.valoracion_producto.cantidad}</dd></div>}
        </dl>
        {!!ficha.especificaciones?.length && <dl className={css.atributos}>{ficha.especificaciones.map((s, i) =>
          <div key={i}><dt>{s.nombre}</dt><dd>{s.valor}</dd></div>)}</dl>}
        {!!ficha.opciones_venta?.length && <dl className={css.atributos}>{ficha.opciones_venta.map((o, i) =>
          <div key={i}><dt>{o.nombre}</dt><dd>{o.valores.join(', ')}
            {o.total_valores && o.total_valores > o.valores.length ? ' (' + o.valores.length + ' de ' + o.total_valores + ')' : ''}</dd></div>)}</dl>}
        {!!fotos.length && <div className={css.fotos}>{fotos.slice(0, limiteFotos).map((f, i) =>
          <button key={i} type="button" onClick={() => setFoto(f)} aria-label={f.etiqueta + ' · ' + (i + 1)}>
            <img src={f.url} loading="lazy" alt={f.etiqueta} />
            {f.tipo !== 'galeria' && <span>{f.etiqueta}</span>}
          </button>)}</div>}
        {fotos.length > limiteFotos && <Boton variante="secundario" tamano="sm" alPulsar={() => setLimiteFotos(n => n + 24)}>
          Ver más fotos ({limiteFotos} de {fotos.length})</Boton>}
        {!!ficha.variantes_venta?.length && <Variantes filas={ficha.variantes_venta} />}
        <p className={css.fuente}>TikTok Shop México · {new Date(ficha.consultado_at * 1000).toLocaleDateString('es-MX')}
          {ficha.actualizacion && ' · Última ficha disponible. TikTok no confirmó la actualización.'}</p>
      </> : !ficha && !fallo ? <p role="status">Consultando la publicación del vendedor…</p> : <>
        <p role="status">{ficha?.estado === 'verificacion_requerida' ? 'TikTok pide una verificación para abrir la publicación.'
          : ficha?.estado === 'sin_datos' ? 'La publicación no ofrece más detalles consultables.'
          : 'No se pudieron recuperar los datos del vendedor.'}</p>
        <Boton variante="secundario" tamano="sm" alPulsar={() => setConsulta(n => n + 1)}>Volver a consultar</Boton>
      </>}
      <p className={css.fuente}><button type="button" onClick={() => void abrirExterno(base)}>Ver publicación en TikTok Shop</button></p>
    </div>
    <Modal abierto={!!foto} alCerrar={() => setFoto(null)} ancho={640} titulo={foto?.etiqueta ?? 'Foto del producto'}>
      {foto && <img className={css.grande} src={foto.url} alt={foto.etiqueta} />}
    </Modal>
  </Seccion>;
}
