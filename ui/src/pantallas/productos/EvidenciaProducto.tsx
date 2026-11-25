import { useEffect, useRef, useState } from 'react';
import type * as C from '@/contrato';
import { Boton, Modal } from '@/componentes';
import { fetchCorte } from '../../nube/servicio';
import { abrirExterno } from '@/plataforma';
import { Seccion } from './FichaCompleta';
import css from './evidencia.module.css';

const estados: Record<string, string> = { pendiente: 'Pendiente de consulta.', error: 'La última consulta falló.', no_aplica: 'No aplica a este producto.', no_disponible: 'La fuente no ofrece esta información.' };
const mensaje = (e: unknown) => e instanceof Error ? e.message : 'No se pudo consultar la ficha.';

function Fuente({ datos }: { datos?: C.BloqueEvidenciaProducto | null | undefined }) {
  if (!datos?.fuente) return null;
  const f = datos.fuente;
  return <p className={css.fuente}><button type="button" onClick={() => void abrirExterno(f.url)}>{f.nombre || 'Ver fuente original'}</button>
    {datos.consultado_at ? ' · ' + new Date(datos.consultado_at * 1000).toLocaleDateString('es-MX') : ''}</p>;
}

function Fotos({ urls, titulo }: { urls: string[]; titulo: string }) {
  const [vista, setVista] = useState('');
  const imagenes = urls.filter(url => url.startsWith('/img/e/'));
  if (imagenes.length === 0) return null;
  return <div className={css.fotos}>{imagenes.map((url, n) => <button type="button" key={url} onClick={() => setVista(url)} aria-label={titulo + ' ' + (n + 1)}>
    <img src={url} loading="lazy" alt={titulo + ' ' + (n + 1)} />
  </button>)}<Modal abierto={!!vista} ancho={560} titulo={titulo} alCerrar={() => setVista('')}>{vista && <img className={css.grande} src={vista} alt={titulo} />}</Modal></div>;
}

export function EvidenciaProducto({ id, extendido }: { id: string; extendido?: C.ProductoExtendido | null | undefined }) {
  const base = '/api/productos/' + encodeURIComponent(id);
  const [actual, setActual] = useState<C.EvidenciaProductoResponse | null>(null);
  const [error, setError] = useState(''), [ocupado, setOcupado] = useState(false);
  const corriendo = useRef(false), activo = useRef(true);
  useEffect(() => { activo.current = true; return () => { activo.current = false; }; }, []);
  const guardado = actual && actual.rev >= (extendido?.evidencia_rev ?? 0) ? actual : null;
  const tallas = guardado ? guardado.tabla_tallas : extendido?.tabla_tallas;
  const resenas = guardado ? guardado.resenas : extendido?.resenas;
  const rev = guardado?.rev ?? extendido?.evidencia_rev ?? 0;
  async function consultar(mas: boolean) {
    if (corriendo.current) return;
    corriendo.current = true; setOcupado(true); setError('');
    try {
      if (mas && resenas?.siguiente_cursor) {
        const r = await fetchCorte(base + '/resenas?cursor=' + encodeURIComponent(resenas.siguiente_cursor), { cache: 'no-store' });
        if (!r.ok) throw new Error('No se pudieron cargar más reseñas.');
        const d: C.ResenasProductoResponse = await r.json();
        if (d.product_id !== id || !d.resenas || d.rev !== rev) throw new Error('La ficha cambió. Vuelve a consultar el producto.');
        const existentes = new Set(resenas.items.map(i => i.id));
        if (activo.current) setActual({ product_id: id, rev, actualizado_at: null, tabla_tallas: tallas ?? null, resenas: { ...d.resenas, items: [...resenas.items, ...d.resenas.items.filter(i => !existentes.has(i.id))] } });
      } else {
        const sesion = await fetchCorte('/api/cloud/revision', { cache: 'no-store' });
        const scope = sesion.ok ? (await sesion.json()).cache_scope : null;
        if (!activo.current) return;
        if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) throw new Error('Comprueba la conexión de tu cuenta en Ajustes.');
        const r = await fetchCorte(base + '/extraer', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CH-Hub': '1', 'X-Corte-Cache-Scope': scope }, body: JSON.stringify({ rev }) });
        const d = await r.json();
        if (!r.ok || d.product_id !== id || !Number.isInteger(d.rev)) throw new Error(d?.error?.mensaje || 'La fuente no confirmó la consulta.');
        if (activo.current) setActual(d);
      }
    } catch (e) { if (activo.current) setError(mensaje(e)); }
    finally { corriendo.current = false; if (activo.current) setOcupado(false); }
  }
  return <Seccion titulo="Tallas y reseñas" acciones={<Boton cargando={ocupado} alPulsar={() => void consultar(false)}>Obtener tallas y reseñas</Boton>}>
    {error && <p role="alert">{error}</p>}
    <div className={css.bloque}><h3>Tabla de tallas</h3>
      {tallas?.tabla ? <>{tallas.tabla.columnas.length > 0 && <div className={css.tabla}><table><caption>{tallas.tabla.unidad || 'Medidas del vendedor'}</caption>
        <thead><tr>{tallas.tabla.columnas.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
        <tbody>{tallas.tabla.filas.map((fila, i) => <tr key={i}>{fila.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>}
        <Fotos urls={tallas.tabla.imagenes} titulo="Tabla de tallas" /></> : <p>{estados[tallas?.estado ?? 'pendiente']}</p>}
      <Fuente datos={tallas} />
    </div>
    <div className={css.bloque}><h3>Reseñas y fotos de compradores</h3>
      {resenas?.estado === 'disponible' ? <>{resenas.total !== null && <p>{resenas.total} reseñas en la fuente{resenas.promedio !== null ? ' · ' + resenas.promedio + ' de 5' : ''}</p>}
        {resenas.items.map(r => <article key={r.id}><strong>{r.estrellas != null ? r.estrellas + ' de 5' : 'Reseña'}{r.compra_verificada ? ' · Compra verificada' : ''}</strong>
          {r.variante && <small>{r.variante}</small>}{r.texto && <p>{r.texto}</p>}<Fotos urls={r.imagenes} titulo="Foto de la reseña" /></article>)}
        {resenas.siguiente_cursor && <Boton deshabilitado={ocupado} alPulsar={() => void consultar(true)}>Ver más reseñas</Boton>}
      </> : <p>{estados[resenas?.estado ?? 'pendiente']}</p>}<Fuente datos={resenas} />
    </div>
  </Seccion>;
}
