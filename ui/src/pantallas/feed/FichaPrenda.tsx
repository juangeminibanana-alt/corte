import { useEffect, useState } from 'react';
import type { ProductoDetalleResponse } from '@/contrato';
import { Foto, Hoja } from '@/componentes';
import { registrarAtras } from '@/plataforma';
import { formato } from '@/dominio';
import { leerEnLinea, type Prenda } from './cuenta';
import css from './feed.module.css';

export function FichaPrenda({ prendas, cerrar }: { prendas: Prenda[]; cerrar: () => void }) {
  const [elegida, elegir] = useState(prendas[0]!);
  const [detalle, setDetalle] = useState<ProductoDetalleResponse | null>(null);
  const [fallo, setFallo] = useState(false);
  useEffect(() => registrarAtras(() => { cerrar(); return true; }), [cerrar]);
  useEffect(() => {
    const c = new AbortController(); setDetalle(null); setFallo(false);
    void leerEnLinea<ProductoDetalleResponse>('/api/productos/' + encodeURIComponent(elegida.id), c.signal).then(d => {
      if (c.signal.aborted) return;
      if (d.product_id !== elegida.id) throw new Error('producto');
      setDetalle(d);
    }).catch(() => { if (!c.signal.aborted) setFallo(true); });
    return () => c.abort();
  }, [elegida.id]);
  const d = detalle?.product_id === elegida.id ? detalle : null;
  const ficha = d?.ficha, foto = ficha?.imagen ?? elegida.imagen;
  const precio = ficha?.precio_venta_min_centavos;
  const maximo = ficha?.precio_venta_max_centavos;
  const variantes = [...new Set(d?.extendido?.muestra?.skus.map(s => s.variante).filter(Boolean))];
  return <Hoja abierta titulo={prendas.length > 1 ? 'Productos del video' : 'Producto del video'} alCerrar={cerrar}>
    {prendas.length > 1 && <div className={css.seleccion}>{prendas.map(p => <button type="button" key={p.id} aria-pressed={elegida.id === p.id} onClick={() => elegir(p)}>{p.nombre}</button>)}</div>}
    <div className={css.prenda}>
      {foto && <Foto url={foto} alt={elegida.nombre} anchoCss={220} proporcion="1:1" radio="md" />}
      <div>{elegida.tienda && <p className={css.tienda}>{elegida.tienda}</p>}<h3>{ficha?.titulo || elegida.nombre}</h3>
        {typeof precio === 'number' && <p className={css.precio}>≈ {formato.dinero(precio)}{typeof maximo === 'number' && maximo > precio ? ' – ' + formato.dinero(maximo) : ''}</p>}
        {d?.categoria_ruta && <p>{d.categoria_ruta}</p>}
        {elegida.variante && <p>Variante de la muestra · {elegida.variante}</p>}
        {variantes.length > 0 && <p>Variantes de muestra · {variantes.join(', ')}</p>}
        <p className={css.fuente}>{elegida.fuente === 'venta' ? 'Vinculado por ventas de este video' : 'Muestra vinculada a este video'}</p>
        {fallo && <p role="status">La ficha completa no está disponible.</p>}
      </div>
    </div>
  </Hoja>;
}
