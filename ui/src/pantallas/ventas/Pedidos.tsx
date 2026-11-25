import { useState, type KeyboardEvent, type ReactElement } from 'react';
import type * as C from '@/contrato';
import type { ErrorHub } from '@/datos';
import { EnlaceRuta } from '@/app';
import { Boton, Chip, ChipFiltro, EstadoVacio, Hoja, Icono, PanelLateral } from '@/componentes';
import { FotoBase } from '../../componentes/Foto';
import { formato } from '@/dominio';
import { copiarTexto } from '@/plataforma';
import { AvisoSeccion, EsqueletoSeccion } from './Estados';
import { detalleLinea, etiquetaEstado, FILTROS_PEDIDOS, nombreLinea, notasLinea, textoTarjetaPedido, tonoEstado, totalPaginas, type FiltroPedidos, type ProductosPedido } from './logica';
import { T } from './textos';
import css from './Ventas.module.css';

function FotoPedido({ url }: { url: C.UrlImagen | null }): ReactElement {
  return (
    <span className={css.fotoPedido}>
      <FotoBase url={url} alt="" anchoCss={76} llenar radio="md" respaldo={
        <span className={css.noFoto} aria-hidden="true"><Icono nombre="Package" tamano={24} /></span>
      } />
    </span>
  );
}

/** Contenido del detalle de un pedido (panel de 480 o hoja). */
export function DetallePedido(p: { orden: C.OrdenVista; productos?: ProductosPedido | undefined }): ReactElement {
  const o = p.orden;
  const [copiado, setCopiado] = useState('');
  async function copiar(): Promise<void> {
    setCopiado(await copiarTexto(o.order_id) ? 'Identificador copiado.' : 'No se pudo copiar. Puedes seleccionar el identificador completo.');
  }
  return (
    <div className={css.detalle}>
      <div className={css.detalleCabeza}>
        <Chip tono={tonoEstado(o.estado)}>{etiquetaEstado(o.estado)}</Chip>
        <div className={css.identidadDetallePedido}>
          <span className={css.detalleId}>{T.detalle.pedido} <b>{o.order_id}</b></span>
          <Boton variante="secundario" tamano="sm" icono="Copy" alPulsar={() => void copiar()}>Copiar ID</Boton>
        </div>
      </div>
      {copiado ? <p role="status">{copiado}</p> : null}
      <dl className={css.detalleTotales}>
        <div>
          <dt>{T.detalle.total}</dt>
          <dd>{formato.dinero(o.total_centavos, { decimales: true })}</dd>
        </div>
        <div>
          <dt>{T.detalle.comisionEstimada}</dt>
          <dd>{formato.dinero(o.comision_estimada_centavos, { decimales: true })}</dd>
        </div>
        <div>
          <dt>{T.detalle.comisionLiquidada}</dt>
          <dd>{o.estado === 'SETTLED' ? formato.dinero(o.comision_real_centavos, { decimales: true }) : '—'}</dd>
        </div>
      </dl>
      <ul className={css.lineas}>
        {o.lineas.map((l, i) => {
          const ficha = p.productos?.get(l.product_id);
          const nombre = nombreLinea(l, ficha);
          const notas = notasLinea(l);
          return (
            <li key={`${l.sku_id}-${i}`} className={css.linea}>
              <div className={css.lineaCabeza}>
                <FotoPedido url={l.imagen || ficha?.imagen || null} />
                <div className={css.lineaTextos}>
                  <EnlaceRuta a={`/productos/${encodeURIComponent(l.product_id)}`} className={css.lineaNombre}>
                    {nombre}
                  </EnlaceRuta>
                  <span className={css.lineaMeta}>
                    {l.tienda_nombre ? `${l.tienda_nombre} · ` : ''}
                    {l.precio_centavos !== null ? T.detalle.cantidad(l.cantidad, formato.dinero(l.precio_centavos, { decimales: true })) : formato.numero(l.cantidad)}
                  </span>
                </div>
              </div>
              <dl className={css.lineaDatos}>
                {detalleLinea(l).map((d) => (
                  <div key={d.id}>
                    <dt>{d.etiqueta}</dt>
                    <dd>{d.valor}</dd>
                  </div>
                ))}
              </dl>
              {notas.length > 0 ? (
                <ul className={css.lineaNotas}>
                  {notas.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              ) : null}
              {l.content_id ? (
                <EnlaceRuta a={`/videos/${encodeURIComponent(l.content_id)}`} className={css.enlacePie}>
                  {T.detalle.verVideo}
                  <Icono nombre="ChevronRight" tamano={16} />
                </EnlaceRuta>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function FilaPedido(p: { orden: C.OrdenVista; productos?: ProductosPedido | undefined; alAbrir?: () => void; a?: string }): ReactElement {
  const t = textoTarjetaPedido(p.orden, p.productos);
  const etiqueta = `Ver pedido ${p.orden.order_id}. ${t.producto}. ${t.fecha}. ${t.estado}. ${t.etiquetaComision}: ${t.comision}`;
  const contenido = (
    <>
      <FotoPedido url={t.imagen} />
      <span className={css.tarjetaPedidoTextos}>
        <span className={css.tarjetaPedidoProducto}>{t.producto}</span>
        <span className={css.tarjetaPedidoMeta} title={p.orden.order_id}>{T.detalle.pedido} {formato.idCorto(p.orden.order_id)}</span>
        <span className={css.tarjetaPedidoMeta}>{t.fecha}{t.extra > 0 ? ` · ${T.pedidos.masProductos(t.extra)}` : ''}</span>
      </span>
      <span className={css.tarjetaPedidoImporte}>
        <span className={css.tarjetaPedidoMeta}>{t.etiquetaComision}</span>
        <span className={css.tarjetaPedidoCifra}>{t.comision}</span>
      </span>
      <span className={css.tarjetaPedidoEstado}>
        <Chip tono={tonoEstado(p.orden.estado)}>{t.estado}</Chip>
      </span>
      <Icono nombre="ChevronRight" tamano={18} className={css.tarjetaPedidoFlecha} />
    </>
  );
  return p.a ? (
    <EnlaceRuta className={css.tarjetaPedido} a={p.a} aria-label={etiqueta}>{contenido}</EnlaceRuta>
  ) : (
    <button type="button" className={css.tarjetaPedido} onClick={p.alAbrir} aria-label={etiqueta}>{contenido}</button>
  );
}

export interface PedidosProps {
  respuesta: C.OrdenesResponse | undefined;
  /** Pedidos ya filtrados (defensa de filtrarPedidos). */
  filas: C.OrdenVista[];
  filtro: FiltroPedidos;
  pagina: number;
  seleccionado: string | null;
  compacto: boolean;
  productos?: ProductosPedido;
  controlesPeriodo?: ReactElement;
  panelDisponible: boolean;
  refrescando: boolean;
  error: ErrorHub | null;
  alCambiarFiltro: (f: FiltroPedidos) => void;
  alCambiarPagina: (n: number) => void;
  alSeleccionar: (id: string | null) => void;
  alReintentar: () => void;
}

export function Pedidos(p: PedidosProps): ReactElement {
  // Si la fuente no aplicó el filtro (filtrarPedidos quitó filas de la página), su `total` no corresponde al chip
  // elegido: se cuentan solo las filas que sí se ven y no se ofrece paginar. Con el hub es lo de siempre.
  const filtroIgnorado = !!p.respuesta && p.filas.length !== p.respuesta.items.length;
  const total = filtroIgnorado ? p.filas.length : (p.respuesta?.total ?? 0);
  const paginas = filtroIgnorado ? 1 : totalPaginas(total, p.respuesta?.por_pagina);
  const sel = p.seleccionado ? (p.filas.find((o) => o.order_id === p.seleccionado) ?? null) : null;

  let cuerpo: ReactElement;
  if (!p.respuesta && p.error) cuerpo = <AvisoSeccion error={p.error} alReintentar={p.alReintentar} />;
  else if (!p.respuesta) cuerpo = <EsqueletoSeccion alto={320} />;
  else if (p.filas.length === 0) {
    cuerpo = (
      <EstadoVacio
        icono="Search"
        titulo={T.pedidos.vacio}
        texto={T.pedidos.vacioTexto}
        {...(p.filtro !== 'todos' ? { accion: { etiqueta: T.pedidos.verTodos, alPulsar: () => p.alCambiarFiltro('todos') } } : {})}
        className={css.vacioPedidos}
      />
    );
  } else {
    function alMover(e: KeyboardEvent<HTMLUListElement>): void {
      const direccion = e.key === 'ArrowDown' || e.key === 'j' ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0;
      if (direccion === 0 || e.altKey || e.ctrlKey || e.metaKey) return;
      const fila = e.target instanceof Element ? e.target.closest('li') : null;
      const siguiente = direccion > 0 ? fila?.nextElementSibling : fila?.previousElementSibling;
      const boton = siguiente?.querySelector<HTMLButtonElement>('button');
      if (boton) {
        e.preventDefault();
        boton.focus();
      }
    }
    cuerpo = (
      <ul className={css.listaPedidos} aria-label={T.pedidos.lista} onKeyDown={alMover}>
        {p.filas.map((o) => (
          <li key={o.order_id}>
            <FilaPedido orden={o} productos={p.productos} alAbrir={() => p.alSeleccionar(o.order_id)} />
          </li>
        ))}
      </ul>
    );
  }

  const detalle = sel ? (
    p.panelDisponible && !p.compacto ? (
      <PanelLateral abierto titulo={T.detalle.titulo(formato.fechaConDia(sel.fecha))} alCerrar={() => p.alSeleccionar(null)}>
        <DetallePedido key={sel.order_id} orden={sel} productos={p.productos} />
      </PanelLateral>
    ) : (
      <Hoja abierta titulo={T.detalle.titulo(formato.fechaConDia(sel.fecha))} alCerrar={() => p.alSeleccionar(null)}>
        <DetallePedido key={sel.order_id} orden={sel} productos={p.productos} />
      </Hoja>
    )
  ) : null;
  const filtros = (
    <div className={css.chipsPedidos} role="group" aria-label={T.pedidos.filtros}>
      {FILTROS_PEDIDOS.map((f) => (
        <ChipFiltro key={f} activo={p.filtro === f} alCambiar={() => p.alCambiarFiltro(f)}>
          {T.pedidos.chips[f]}
        </ChipFiltro>
      ))}
    </div>
  );

  return (
    <>
      <section className={css.pedidos} aria-label={T.pedidos.lista}>
        <div className={css.pedidosCabeza}>
          {p.respuesta ? <span className={css.pedidosTotal}>{T.pedidos.total(total, formato.numero(total))}</span> : null}
        </div>
        {p.compacto ? (
          <details className={css.filtroPedidoMovil}>
            <summary>Filtrar pedidos{p.filtro !== 'todos' ? ` · ${T.pedidos.chips[p.filtro]}` : ''}</summary>
            {p.controlesPeriodo}
            {filtros}
          </details>
        ) : filtros}
        <div className={p.refrescando ? css.refrescando : undefined}>{cuerpo}</div>
        {p.respuesta && paginas > 1 ? (
          <nav className={css.paginacion} aria-label={T.pedidos.titulo}>
            <Boton variante="secundario" tamano="sm" icono="ChevronLeft" deshabilitado={p.pagina <= 1} alPulsar={() => p.alCambiarPagina(p.pagina - 1)}>
              {T.pedidos.anterior}
            </Boton>
            <span className={css.paginaTexto} aria-live="polite">
              {T.pedidos.pagina(formato.numero(p.pagina), formato.numero(paginas))}
            </span>
            <Boton variante="secundario" tamano="sm" iconoFinal="ChevronRight" deshabilitado={p.pagina >= paginas} alPulsar={() => p.alCambiarPagina(p.pagina + 1)}>
              {T.pedidos.siguiente}
            </Boton>
          </nav>
        ) : null}
      </section>
      {detalle}
    </>
  );
}
