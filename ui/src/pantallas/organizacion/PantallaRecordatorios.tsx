import { useRef, useState, type ReactElement } from 'react';
import type { Recordatorio } from '@/contrato';
import { Pantalla } from '@/app';
import { Boton, CampoTexto, EncabezadoPantalla, Modal, Segmentado, SelectorFechaHora, useToast } from '@/componentes';
import { useAcciones, useConsulta, type ResultadoAccion } from '@/datos';
import { epochDeFecha, formato, hoyLocal, nuevoId, sumarDias } from '@/dominio';
import { EnlaceEntidad } from '../../bloques/catalogo/EnlaceEntidad';
import css from './organizacion.module.css';

const repeticiones = { no: 'No repetir', diario: 'Cada día', semanal: 'Cada semana' } as const;
type Filtro = 'activo' | 'hecho' | 'todos';
type Edicion = { tipo: 'nuevo' } | { tipo: 'editar' | 'borrar'; item: Recordatorio };

function Editor({ item, guardar, ocupado }: {
  item: Recordatorio | null;
  guardar: (titulo: string, fecha: number, repetir: Recordatorio['repetir']) => void;
  ocupado: boolean;
}): ReactElement {
  const [titulo, setTitulo] = useState(item?.titulo ?? '');
  const [fecha, setFecha] = useState(() => item?.vence_at ?? epochDeFecha(sumarDias(hoyLocal(), 1), 10, 0));
  const [repetir, setRepetir] = useState<Recordatorio['repetir']>(item?.repetir ?? 'no');
  return <form className={css.formulario} onSubmit={ev => { ev.preventDefault(); if (!ocupado && titulo.trim()) guardar(titulo.trim(), fecha, repetir); }}>
    <CampoTexto etiqueta="Título" valor={titulo} alCambiar={setTitulo} maximo={200} />
    <SelectorFechaHora etiqueta="Fecha y hora" valor={fecha} alCambiar={setFecha} />
    <Segmentado<Recordatorio['repetir']> etiqueta="Repetir" valor={repetir} opciones={[
      { valor: 'no', etiqueta: repeticiones.no }, { valor: 'diario', etiqueta: repeticiones.diario }, { valor: 'semanal', etiqueta: repeticiones.semanal },
    ]} alCambiar={setRepetir} />
    <Boton variante="primario" tipo="submit" cargando={ocupado} deshabilitado={ocupado || !titulo.trim()}>Guardar recordatorio</Boton>
  </form>;
}

export function PantallaRecordatorios(): ReactElement {
  const consulta = useConsulta('recordatorios', {});
  const acciones = useAcciones();
  const toast = useToast();
  const [filtro, setFiltro] = useState<Filtro>('activo');
  const [edicion, setEdicion] = useState<Edicion | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const enCurso = useRef(false);
  const items = (consulta.datos?.items ?? []).filter(r => filtro === 'todos' || r.estado === filtro);
  const cerrar = (): void => { if (!enCurso.current) setEdicion(null); };

  async function cambiar(operar: () => Promise<ResultadoAccion<unknown>>): Promise<void> {
    if (enCurso.current) return;
    enCurso.current = true;
    setOcupado(true);
    try {
      const resultado = await operar();
      if (resultado.estado === 'error' || resultado.estado === 'conflicto') {
        toast.mostrar({ texto: resultado.error?.mensaje ?? 'El recordatorio cambió. Revisa la versión actual.', tono: 'error' });
        if (resultado.estado === 'conflicto') { setEdicion(null); void consulta.refrescar(); }
      } else {
        setEdicion(null);
        toast.mostrar({ texto: resultado.estado === 'en_cola' ? 'Guardado en este dispositivo. Se enviará al recuperar la conexión.' : 'Recordatorios actualizados.', tono: 'ok' });
      }
    } catch {
      toast.mostrar({ texto: 'No pudimos guardar el cambio. Vuelve a intentarlo.', tono: 'error' });
    } finally { enCurso.current = false; setOcupado(false); }
  }

  const guardar = (titulo: string, fecha: number, repetir: Recordatorio['repetir']): void => {
    if (!edicion || edicion.tipo === 'borrar') return;
    const valores = { titulo, vence_at: fecha, repetir };
    void cambiar(() => edicion.tipo === 'editar'
      ? acciones.editarRecordatorio(edicion.item.id, { ...valores, rev: edicion.item.rev })
      : acciones.crearRecordatorio({ ...valores, id: nuevoId(), entidad: 'general', entidad_id: null }));
  };
  return <Pantalla titulo="Recordatorios" lista={!!consulta.datos || !!consulta.error} className={css.pagina}>
    <EncabezadoPantalla titulo="Recordatorios" volver={{ a: '/bandeja', etiqueta: 'Actividad' }} />
    <div className={css.acciones}>
      <Segmentado<Filtro> etiqueta="Filtrar recordatorios" valor={filtro} opciones={[
        { valor: 'activo', etiqueta: 'Activos' }, { valor: 'hecho', etiqueta: 'Hechos' }, { valor: 'todos', etiqueta: 'Todos' },
      ]} alCambiar={setFiltro} />
      <Boton variante="primario" icono="Plus" deshabilitado={ocupado} alPulsar={() => setEdicion({ tipo: 'nuevo' })}>Añadir recordatorio</Boton>
    </div>
    {consulta.error && <div role="alert">{consulta.error.mensaje} <Boton variante="secundario" alPulsar={() => void consulta.refrescar()}>Reintentar</Boton></div>}
    {consulta.cargando && !consulta.datos && <p role="status">Cargando recordatorios…</p>}
    {consulta.datos && !items.length && <p>No hay recordatorios en esta vista.</p>}
    <ul className={css.lista}>{items.map(r => <li key={r.id}>
      <div><strong>{r.titulo}</strong><p>{formato.fechaConDia(r.vence_at)}, {formato.hora(r.vence_at)} · {r.repetir === 'no' ? 'Una vez' : repeticiones[r.repetir]} · {{ activo: 'Activo', hecho: 'Hecho', cancelado: 'Cancelado' }[r.estado]}</p>
        <EnlaceEntidad entidad={r.entidad} id={r.entidad_id} /></div>
      <div className={css.acciones}>
        <Boton variante="secundario" tamano="sm" deshabilitado={ocupado} alPulsar={() => void cambiar(() => acciones.editarRecordatorio(r.id, { estado: r.estado === 'activo' ? 'hecho' : 'activo', rev: r.rev }))}>{r.estado === 'activo' ? 'Marcar hecho' : 'Reactivar'}</Boton>
        <Boton variante="fantasma" tamano="sm" deshabilitado={ocupado} alPulsar={() => setEdicion({ tipo: 'editar', item: r })}>Editar</Boton>
        <Boton variante="fantasma" tamano="sm" deshabilitado={ocupado} alPulsar={() => setEdicion({ tipo: 'borrar', item: r })}>Eliminar</Boton>
      </div>
    </li>)}</ul>
    {edicion?.tipo === 'borrar' ? <Modal abierto titulo="¿Eliminar este recordatorio?" alCerrar={cerrar} descripcion={edicion.item.titulo}
      pie={<><Boton variante="fantasma" deshabilitado={ocupado} alPulsar={cerrar}>Cancelar</Boton><Boton variante="peligro" cargando={ocupado} alPulsar={() => void cambiar(() => acciones.borrarRecordatorio(edicion.item.id, edicion.item.rev))}>Eliminar recordatorio</Boton></>} /> :
      edicion && <Modal abierto titulo={edicion.tipo === 'editar' ? 'Editar recordatorio' : 'Añadir recordatorio'} alCerrar={cerrar}>
        <Editor item={edicion.tipo === 'editar' ? edicion.item : null} guardar={guardar} ocupado={ocupado} />
      </Modal>}
  </Pantalla>;
}
