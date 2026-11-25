import { useEffect, useMemo, useState, type ReactElement } from 'react';
import type { MuestraVista } from '@/contrato';
import { EnlaceRuta, Pantalla, navegar } from '@/app';
import { Boton, EncabezadoPantalla, Icono, Menu } from '@/componentes';
import { BandaImporte } from '../../componentes/BandaImporte';
import { FotoBase } from '../../componentes/Foto';
import { useConsulta, useSesion, useSync } from '@/datos';
import { ahoraS, epochDeFecha, esPendiente, formato, hoyLocal, sumarDias } from '@/dominio';
import { comisionDelPeriodo } from '../ventas/logica';
import { FilaPedido } from '../ventas/Pedidos';
import { nombreProducto } from './logica';
import { VentasActuales } from './VentasActuales';
import css from './Resumen.module.css';

function ordenarPrioridades(items: readonly MuestraVista[]): MuestraVista[] {
  return items.filter(esPendiente).sort((a, b) =>
    Number(b.grupo === 'vencida') - Number(a.grupo === 'vencida') ||
    (a.fecha_limite_at ?? Number.MAX_SAFE_INTEGER) - (b.fecha_limite_at ?? Number.MAX_SAFE_INTEGER) ||
    (a.posicion_cola ?? Number.MAX_SAFE_INTEGER) - (b.posicion_cola ?? Number.MAX_SAFE_INTEGER) ||
    a.application_id.localeCompare(b.application_id),
  ).slice(0, 5);
}

function Plazo({ muestra }: { muestra: MuestraVista }): ReactElement {
  if (muestra.grupo === 'vencida') return <span className={css.plazo} data-urgente="">Plazo vencido</span>;
  if (muestra.fecha_limite_at !== null) {
    const urgente = muestra.fecha_limite_at - ahoraS() < 48 * 3600;
    return <span className={css.plazo} data-urgente={urgente ? '' : undefined}>Vence {formato.fechaConDia(muestra.fecha_limite_at)}</span>;
  }
  return <span className={css.plazo}>{muestra.grupo === 'pausada' ? 'Muestra pausada' : 'Por organizar'}</span>;
}

function destinoMuestra(muestra: MuestraVista): string {
  return `/muestras/m/${encodeURIComponent(muestra.application_id)}`;
}

function FotoPrioridad({ muestra, principal = false }: { muestra: MuestraVista; principal?: boolean }): ReactElement {
  return (
    <span className={principal ? css.fotoPrincipal : css.fotoPequena}>
      <FotoBase url={muestra.producto.imagen} alt="" anchoCss={principal ? 490 : 48} llenar radio="md" prioridad={principal ? 'alta' : 'normal'}
        respaldo={<span className={css.respaldoFoto} aria-hidden="true"><Icono nombre="Package" tamano={24} /></span>} />
    </span>
  );
}

function Prioridad({ muestra, otras }: { muestra: MuestraVista; otras: readonly MuestraVista[] }): ReactElement {
  return (
    <>
      <EnlaceRuta a={destinoMuestra(muestra)} className={css.prioridadImagen} aria-label={`Ver muestra ${nombreProducto(muestra)}`}>
        <FotoPrioridad muestra={muestra} principal />
      </EnlaceRuta>
      <div className={css.ficha}>
        <h3>{nombreProducto(muestra)}</h3>
        <p>{[muestra.tienda.nombre, muestra.variante].filter(Boolean).join(' · ')}</p>
        <Plazo muestra={muestra} />
        <EnlaceRuta a={destinoMuestra(muestra)} className={css.accionPrincipal}>
          Gestionar muestra <Icono nombre="ArrowRight" tamano={18} />
        </EnlaceRuta>
      </div>
      {otras.length > 0 ? (
        <ul className={css.prioridades}>
          {otras.map((otra) => (
            <li key={otra.application_id}>
              <EnlaceRuta a={destinoMuestra(otra)} className={css.prioridad}>
                <FotoPrioridad muestra={otra} />
                <span><strong>{nombreProducto(otra)}</strong><Plazo muestra={otra} /></span>
                <Icono nombre="ChevronRight" tamano={18} />
              </EnlaceRuta>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

export function PantallaInicio(): ReactElement {
  const sesion = useSesion();
  const sync = useSync();
  const muestras = useConsulta('muestras', {});
  const dashboard = useConsulta('dashboard', { periodo: '30d' });
  const conectada = sesion.datos?.conexion.estado === 'conectada';
  const hayDatos = sesion.datos?.datos.hay_datos === true || sesion.datos?.datos.ultima_sync_ok_at != null;
  const ordenes = useConsulta('ordenes', { pagina: 1, por_pagina: 4 }, { activa: hayDatos });
  const [actualizando, setActualizando] = useState(false);
  const [hoy, setHoy] = useState(() => hoyLocal());
  useEffect(() => {
    const ponerAlDia = (): void => setHoy(hoyLocal());
    const segundosHastaManana = epochDeFecha(sumarDias(hoy, 1)) - ahoraS();
    const temporizador = window.setTimeout(ponerAlDia, Math.max(1, segundosHastaManana) * 1000);
    window.addEventListener('focus', ponerAlDia);
    document.addEventListener('visibilitychange', ponerAlDia);
    return () => {
      window.clearTimeout(temporizador);
      window.removeEventListener('focus', ponerAlDia);
      document.removeEventListener('visibilitychange', ponerAlDia);
    };
  }, [hoy]);
  const [aviso, setAviso] = useState('');
  const prioridades = useMemo(() => ordenarPrioridades(muestras.datos?.items ?? []), [muestras.datos]);
  const destacada = prioridades[0];
  const kpis = hayDatos ? dashboard.datos?.kpis : undefined;
  const productos = useMemo(() => new Map((dashboard.datos?.top_productos ?? []).map((p) => [p.product_id, p])), [dashboard.datos]);
  const ocupado = actualizando || sync.estado?.en_curso === true;
  const lista = !sesion.cargando && !muestras.cargando && !dashboard.cargando;

  const actualizar = async (): Promise<void> => {
    if (ocupado) return;
    setActualizando(true);
    setAviso('');
    try {
      if (conectada && sync.puede) await sync.sincronizar();
      await Promise.all([sesion.refrescar(), muestras.refrescar(), dashboard.refrescar(), ...(hayDatos ? [ordenes.refrescar()] : [])]);
      setAviso(conectada ? 'Actualización solicitada. Tus datos aparecerán al terminar la sincronización.' : 'Actualización solicitada. Conecta tu cuenta para traer tus resultados.');
    } catch {
      setAviso('No pudimos actualizar. Revisa tu conexión e inténtalo de nuevo.');
    } finally {
      setActualizando(false);
    }
  };
  const comision = comisionDelPeriodo(kpis);
  const desglose = [
    { etiqueta: 'Liquidada', valor: formato.dinero(kpis?.comision_liquidada_centavos, { decimales: true }) },
    { etiqueta: 'Por liquidar', valor: formato.dinero(kpis?.comision_por_liquidar_centavos, { decimales: true }) },
    { etiqueta: 'Ventas generadas', valor: formato.dinero(kpis?.ventas_centavos) },
  ];

  return (
    <Pantalla titulo="Resumen del día" lista={lista} className={css.pantalla}>
      <div className={css.resumen}>
        <EncabezadoPantalla titulo="Resumen del día" contexto={formato.fechaLarga(hoy)} acciones={<>
            <Boton variante="secundario" icono="RefreshCw" cargando={ocupado} alPulsar={() => void actualizar()}>{ocupado ? 'Actualizando…' : 'Actualizar'}</Boton>
            <Menu etiqueta="Más acciones de Hoy" opciones={[
              { id: 'notas', etiqueta: 'Notas', icono: 'Pencil', alPulsar: () => navegar('/notas') },
              { id: 'recordatorios', etiqueta: 'Recordatorios', icono: 'Bell', alPulsar: () => navegar('/recordatorios') },
            ]} />
          </>} />
        <p className={css.aviso} role="status">{aviso}</p>

        {hayDatos && <VentasActuales datos={dashboard.datos?.actualidad} hoy={hoy} />}
        {sesion.error ? (
          <div className={css.conectar} role="alert">
            <Icono nombre="CircleAlert" tamano={24} />
            <p>No pudimos cargar tu cuenta. {sesion.error.mensaje}</p>
            <Boton tamano="sm" alPulsar={() => void actualizar()}>Reintentar</Boton>
          </div>
        ) : !sesion.cargando && !conectada ? (
          <section className={css.conectar} aria-labelledby="inicio-conectar">
            <div>
              <h2 id="inicio-conectar">Conecta tu cuenta de TikTok Shop</h2>
              <p>Tus pedidos y comisiones aparecen después de la primera sincronización.</p>
            </div>
            <Boton variante="primario" tamano="lg" alPulsar={() => navegar('/ajustes/tiktok')}>Conectar cuenta</Boton>
          </section>
        ) : null}

        <div className={css.columnas}>
          <section className={css.actividad} aria-labelledby="inicio-pedidos" aria-busy={hayDatos && ordenes.cargando}>
            <header className={css.cabeceraSeccion}>
              <h2 id="inicio-pedidos">Pedidos recientes</h2>
              <EnlaceRuta a="/ventas/pedidos" className={css.enlace}>Ver todos <Icono nombre="ArrowRight" tamano={16} /></EnlaceRuta>
            </header>
            {hayDatos && ordenes.datos?.items.length ? (
              <ul className={css.pedidos}>
                {ordenes.datos.items.slice(0, 4).map((orden) => <li key={orden.order_id}>
                  <FilaPedido orden={orden} productos={productos} a={`/ventas/pedidos?periodo=todo&pedido=${encodeURIComponent(orden.order_id)}`} />
                </li>)}
              </ul>
            ) : (
              <div className={css.vacio}>
                {hayDatos && ordenes.error ? <><p role="alert">No pudimos cargar tus pedidos.</p><Boton alPulsar={() => void ordenes.refrescar()}>Reintentar</Boton></> :
                  <p role={hayDatos && ordenes.cargando ? 'status' : undefined}>{hayDatos && ordenes.cargando ? 'Cargando pedidos…' : 'Aquí verás tus pedidos recientes.'}</p>}
              </div>
            )}
          </section>
          <section className={css.prioridadBloque} aria-labelledby="inicio-prioridades">
            <header className={css.cabeceraSeccion}>
              <h2 id="inicio-prioridades">Tu prioridad</h2>
              <EnlaceRuta a="/muestras" className={css.enlace}>Ver muestras</EnlaceRuta>
            </header>
            {destacada ? <Prioridad muestra={destacada} otras={prioridades.slice(1)} /> :
              <div className={css.vacio}>
                {muestras.cargando ? <p role="status">Cargando tus muestras…</p> : muestras.error ?
                  <><p role="alert">No pudimos cargar tus muestras.</p><Boton alPulsar={() => void muestras.refrescar()}>Reintentar</Boton></> :
                  <p>{muestras.datos?.items.length ? 'Tus muestras están al día.' : 'Tus próximas muestras aparecerán aquí.'}</p>}
              </div>}
            <Boton variante="secundario" icono="Sparkles" alPulsar={() => navegar('/ia')}>Arma mi plan de hoy</Boton>
          </section>
        </div>
        <div className={css.resultados} aria-busy={dashboard.cargando}>
          <BandaImporte titulo={comision.etiqueta} valor={comision.valor} periodo="Últimos 30 días" enlace="/ventas?periodo=30d" />
          <dl className={css.desglose}>
            {desglose.map((metrica) => <div key={metrica.etiqueta}><dt>{metrica.etiqueta}</dt><dd>{metrica.valor}</dd></div>)}
          </dl>
          {dashboard.error ? <p className={css.errorSeccion} role="alert">No pudimos cargar tus resultados. Usa Actualizar para volver a intentarlo.</p> : null}
        </div>
      </div>
    </Pantalla>
  );
}
