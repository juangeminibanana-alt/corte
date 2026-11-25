import { useMemo, useState } from 'react';
import { Check, Search, Shirt } from 'lucide-react';
import { useConsulta } from '@/datos';
import { Modal } from '@/componentes';
import { FotoBase } from '../../componentes/Foto';
import { partirPromocion, todosLosProductos, vistaDetalle, type ElementoProducto } from '../productos/logica';
import css from './chat.module.css';

export type Prenda = Pick<ElementoProducto, 'product_id' | 'nombre' | 'imagen'>;
export function usePrendas(id: string | null, abierto: boolean) {
  const productos = useConsulta('productos', {}, { activa: abierto });
  const muestras = useConsulta('muestras', { recibidas: true }, { activa: abierto });
  const ficha = useConsulta('producto', { id: id ?? '' }, { activa: !!id });
  const prendas = useMemo(() => {
    const lista: Prenda[] = todosLosProductos(productos.datos?.items ?? [], muestras.datos?.items ?? []).map(p => ({
      product_id: p.product_id, imagen: p.imagen,
      nombre: partirPromocion(p.fila?.titulo || p.muestra?.producto.titulo || null).resto || p.nombre,
    }));
    if (ficha.datos && ficha.datos.product_id === id) {
      const vista = vistaDetalle(ficha.datos);
      const existente = lista.find(p => p.product_id === id);
      if (existente) {
        existente.nombre = vista.tituloCompleto || existente.nombre;
        existente.imagen = vista.imagen || existente.imagen;
      } else {
        lista.push({ product_id: ficha.datos.product_id, nombre: vista.tituloCompleto || vista.nombre, imagen: vista.imagen });
      }
    }
    return lista.filter(p => /^\d{1,25}$/.test(p.product_id));
  }, [id, productos.datos, muestras.datos, ficha.datos]);
  return { prendas, cargando: productos.cargando || muestras.cargando, fallo: !!(productos.error || muestras.error), reintentar: () => { void productos.refrescar(); void muestras.refrescar(); } };
}

const normalizar = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function FotoPrenda({ prenda, ancho = 32 }: { prenda?: Prenda | undefined; ancho?: number }) {
  return <span className={css.miniatura} aria-hidden="true" style={{ width: ancho, height: ancho }}>
    <FotoBase url={prenda?.imagen ?? null} alt="" anchoCss={ancho} llenar respaldo={<Shirt size={17} />} />
  </span>;
}

export function SelectorPrenda({ prendas, actual, cargando, fallo, reintentar, elegir, cerrar }: ReturnType<typeof usePrendas> & {
  actual: string | null; elegir: (p: Prenda) => void; cerrar: () => void;
}) {
  const [busca, setBusca] = useState('');
  const [limite, setLimite] = useState(40);
  const filtradas = useMemo(() => prendas.filter(p => normalizar(p.nombre).includes(normalizar(busca.trim()))), [prendas, busca]);
  return <Modal abierto titulo="Elegir una prenda" ancho={560} alCerrar={cerrar}>
    <div className={css.buscador}><Search size={18} aria-hidden="true" />
      <input aria-label="Buscar prenda" type="search" placeholder="Buscar en mis prendas" value={busca} onChange={e => { setBusca(e.target.value); setLimite(40); }} /></div>
    {cargando && <p className={css.nota} role="status">Cargando tus prendas…</p>}
    {fallo && <p className={css.nota} role="alert">No se pudo cargar todo el catálogo. <button type="button" onClick={reintentar}>Reintentar</button></p>}
    {!cargando && !fallo && !filtradas.length && <p className={css.nota}>{busca ? 'No encontramos prendas con ese nombre.' : 'Todavía no tienes prendas sincronizadas.'}</p>}
    <ul className={css.productos}>{filtradas.slice(0, limite).map(p => <li key={p.product_id}><button type="button" aria-pressed={p.product_id === actual} onClick={() => elegir(p)}>
      <FotoPrenda prenda={p} ancho={48} /><span>{p.nombre}</span>{p.product_id === actual && <Check size={17} aria-hidden="true" />}</button></li>)}</ul>
    {filtradas.length > limite && <button className={css.mas} type="button" onClick={() => setLimite(n => n + 40)}>Ver más prendas</button>}
  </Modal>;
}
