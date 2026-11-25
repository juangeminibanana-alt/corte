/**
 * ListaNotas (01 §4.3 tarjeta 7, §4.10, §4.12, §7.2): notas locales de una entidad —crear, editar con guardado
 * automático, fijar arriba y borrar con Deshacer—. Funciona sin conexión: en Android las ops van a la cola y el estado
 * dice «Guardado en este celular · se enviará a tu PC».
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import type * as C from '@/contrato';
import { AreaTexto, Boton, Esqueleto, Icono, Menu, useToast } from '@/componentes';
import { useAcciones, useConsulta, type EstadoAccion } from '@/datos';
import { formato, nuevoId } from '@/dominio';
import { PLACEHOLDER_NOTA, T } from '../textos';
import { cx } from '../util/comun';
import { esClienteNativo, espacioVerificado } from '../../nube/entorno';
import { actualizarBorrador, leerBorrador, useBorradorNota } from './borradoresNotas';
import { EnlaceEntidad } from './EnlaceEntidad';
import css from './ListaNotas.module.css';

type EstadoGuardado = { tipo: 'guardando' } | { tipo: 'guardado'; enCola: boolean } | { tipo: 'error'; texto: string } | null;

function textoEstado(e: EstadoGuardado): string | null {
  if (e === null) return null;
  if (e.tipo === 'guardando') return T.guardando;
  if (e.tipo === 'error') return e.texto;
  return e.enCola ? T.enCola : T.guardado;
}

function estadoDe(r: { estado: EstadoAccion; error: { mensaje: string } | null }): EstadoGuardado {
  if (r.estado === 'conflicto') return { tipo: 'error', texto: T.conflictoNota };
  if (r.estado === 'error') return { tipo: 'error', texto: r.error?.mensaje ?? T.errorGenerico };
  return { tipo: 'guardado', enCola: r.estado === 'en_cola' };
}

/** Orden: fijadas primero y luego la más reciente. */
export function ordenarNotas(notas: C.Nota[]): C.Nota[] {
  return [...notas].sort((a, b) => (a.fijada !== b.fijada ? (a.fijada ? -1 : 1) : b.actualizado_at - a.actualizado_at));
}

function espacioNotas(): string | null {
  return espacioVerificado() ?? (esClienteNativo() ? null : 'local');
}

function EditorNota({ clave, espacio, nota, alEstado }: {
  clave: string; espacio: string | null; nota: C.Nota; alEstado: (e: EstadoGuardado) => void;
}): ReactElement {
  const acciones = useAcciones();
  const { texto, base, ocupado, pausado, conflicto } = useBorradorNota(clave);
  const guardar = useCallback(async (terminar: boolean) => {
    const actual = leerBorrador(clave);
    const limpio = actual.texto.trim();
    if (!espacio || espacioNotas() !== espacio || actual.ocupado || !actual.base || !limpio) return;
    if (limpio === actual.base.texto.trim()) {
      if (terminar) actualizarBorrador(clave, null);
      return;
    }
    actualizarBorrador(clave, { ocupado: true });
    alEstado({ tipo: 'guardando' });
    try {
      const r = await acciones.editarNota(nota.id, { texto: limpio, rev: actual.base.rev });
      if (r.estado === 'aplicada' || r.estado === 'en_cola') {
        const alDia = leerBorrador(clave).texto.trim() === limpio;
        const confirmada = r.objeto ?? { ...actual.base, texto: limpio, rev: actual.base.rev + 1 };
        actualizarBorrador(clave, terminar && alDia ? null : { ocupado: false, base: confirmada, pausado: false, conflicto: null });
        alEstado(alDia ? estadoDe(r) : { tipo: 'guardando' });
      } else {
        const vigente = r.estado === 'conflicto' ? r.objeto : null;
        actualizarBorrador(clave, { ocupado: false, pausado: true, conflicto: vigente, base: vigente ?? actual.base });
        alEstado(estadoDe(r));
      }
    } catch {
      actualizarBorrador(clave, { ocupado: false, pausado: true });
      alEstado({ tipo: 'error', texto: T.errorGenerico });
    }
  }, [acciones, clave, espacio, nota.id, alEstado]);

  useEffect(() => {
    if (ocupado || pausado || !base || !texto.trim() || texto.trim() === base.texto.trim()) return;
    const temporizador = window.setTimeout(() => void guardar(false), 700);
    return () => window.clearTimeout(temporizador);
  }, [texto, base, ocupado, pausado, guardar]);

  return <>
    <AreaTexto etiqueta={T.editarNota} etiquetaOculta valor={texto} autoFoco filas={3} maximo={2000}
      alCambiar={v => { actualizarBorrador(clave, { texto: v, pausado: !!conflicto }); alEstado(null); }}
      className={cx(css.area)} />
    {conflicto && <p role="alert">Versión guardada en el otro dispositivo: {conflicto.texto}</p>}
    <div className={css.pieNota}>
      {conflicto && <Boton variante="fantasma" tamano="sm" deshabilitado={ocupado} alPulsar={() => actualizarBorrador(clave, null)}>Conservar la versión guardada</Boton>}
      <Boton variante="secundario" tamano="sm" deshabilitado={ocupado || !texto.trim()} alPulsar={() => void guardar(true)}>
        {conflicto ? 'Guardar mi versión' : T.listoNota}
      </Boton>
    </div>
  </>;
}

function Nota(p: { espacio: string | null; nota: C.Nota; alEstado: (e: EstadoGuardado) => void; mostrarEntidad?: boolean }): ReactElement {
  const acciones = useAcciones();
  const toast = useToast();
  const { nota } = p;
  const clave = JSON.stringify([p.espacio, nota.entidad, nota.entidad_id, nota.id]);
  const editando = useBorradorNota(clave).base !== null;

  const opciones = [
    { id: 'editar', etiqueta: T.editarNota, icono: 'Pencil' as const, alPulsar: () => actualizarBorrador(clave, { base: nota, texto: nota.texto }) },
    nota.fijada
      ? { id: 'desfijar', etiqueta: T.desfijarNota, icono: 'Pin' as const, alPulsar: () => void acciones.editarNota(nota.id, { fijada: false, rev: nota.rev }).then((r) => p.alEstado(estadoDe(r))) }
      : { id: 'fijar', etiqueta: T.fijarNota, icono: 'Pin' as const, alPulsar: () => void acciones.editarNota(nota.id, { fijada: true, rev: nota.rev }).then((r) => p.alEstado(estadoDe(r))) },
    {
      id: 'borrar', etiqueta: T.borrarNota, icono: 'Trash2' as const, peligro: true,
      alPulsar: () => void acciones.borrarNota(nota.id, nota.rev).then((r) => {
        if (r.estado === 'aplicada' || r.estado === 'en_cola') {
          toast.mostrar({ texto: T.notaBorrada, tono: 'ok', accion: { etiqueta: T.deshacer, alPulsar: () => void r.deshacer() }, duracion_ms: 6000 });
        } else p.alEstado(estadoDe(r));
      }),
    },
  ];

  return (
    <li className={cx(css.nota, nota.fijada && css.fijada)}>
      {p.mostrarEntidad && <div className={css.fecha}><EnlaceEntidad entidad={nota.entidad} id={nota.entidad_id} /></div>}
      {editando
        ? <EditorNota clave={clave} espacio={p.espacio} nota={nota} alEstado={p.alEstado} />
        : <p className={css.texto}>{nota.texto}</p>}
      <div className={css.pieNota}>
        <span className={css.fecha}>
          {nota.fijada ? (
            <span className={css.marcaFijada}>
              <Icono nombre="Pin" tamano={14} /> {T.notaFijada}
            </span>
          ) : null}
          {formato.relativa(nota.actualizado_at)}
        </span>
        {!editando && <Menu etiqueta={T.accionesNota} opciones={opciones} />}
      </div>
    </li>
  );
}

type PropsLista = { entidad: C.EntidadNota; entidadId: string | null; titulo?: string; className?: string; todas?: boolean };

export function ListaNotas(p: PropsLista): ReactElement {
  const espacio = espacioNotas();
  const clave = JSON.stringify([espacio, p.entidad, p.entidadId, null]);
  return <ListaEnEntidad key={clave} {...p} espacio={espacio} clave={clave} />;
}

function ListaEnEntidad(p: PropsLista & { espacio: string | null; clave: string }): ReactElement {
  const params = p.todas ? {} : p.entidadId !== null ? { entidad: p.entidad, entidad_id: p.entidadId } : { entidad: p.entidad };
  const consulta = useConsulta('notas', params);
  const acciones = useAcciones();
  const { texto: borrador, ocupado: creando } = useBorradorNota(p.clave);
  const [estado, setEstado] = useState<EstadoGuardado>(null);
  const notas = useMemo(
    () => ordenarNotas((consulta.datos?.items ?? []).filter((n) => p.todas || (n.entidad === p.entidad && n.entidad_id === p.entidadId))),
    [consulta.datos, p.entidad, p.entidadId, p.todas],
  );

  const agregar = async (): Promise<void> => {
    const registro = leerBorrador(p.clave);
    const texto = registro.texto.trim();
    if (!p.espacio || espacioNotas() !== p.espacio || !texto || registro.ocupado) return;
    const intento = registro.intento?.texto === texto ? registro.intento
      : { id: nuevoId(), entidad: p.entidad, entidad_id: p.entidadId, texto };
    actualizarBorrador(p.clave, { ocupado: true, intento });
    setEstado({ tipo: 'guardando' });
    try {
      const r = await acciones.crearNota(intento);
      if (r.estado === 'aplicada' || r.estado === 'en_cola') {
        const alDia = leerBorrador(p.clave).texto.trim() === texto;
        actualizarBorrador(p.clave, alDia ? null : { ocupado: false, intento: null });
        setEstado(alDia ? estadoDe(r) : null);
      } else {
        actualizarBorrador(p.clave, { ocupado: false });
        setEstado(estadoDe(r));
      }
    } catch {
      actualizarBorrador(p.clave, { ocupado: false });
      setEstado({ tipo: 'error', texto: 'No pudimos confirmar la nota. Vuelve a pulsar Agregar nota.' });
    }
  };

  const textoGuardado = textoEstado(estado);
  return (
    <section className={cx(css.raiz, p.className)} aria-label={p.titulo ?? T.notas}>
      <header className={css.cabeza}>
        <h3 className={css.titulo}>{p.titulo ?? T.notas}</h3>
        <span className={cx(css.estado, estado?.tipo === 'error' && css.estadoError)} aria-live="polite">
          {textoGuardado}
        </span>
      </header>
      <div className={css.nueva}>
        <AreaTexto
          etiqueta={T.nuevaNota}
          etiquetaOculta
          valor={borrador}
          alCambiar={texto => { actualizarBorrador(p.clave, texto || creando ? { texto } : null); setEstado(null); }}
          placeholder={PLACEHOLDER_NOTA[p.entidad]}
          filas={2}
          maximo={2000}
          className={cx(css.area)}
        />
        <Boton variante="secundario" tamano="sm" icono="Plus" deshabilitado={borrador.trim() === ''} cargando={creando} alPulsar={() => void agregar()} className={cx(css.agregar)}>
          {T.agregarNotaBoton}
        </Boton>
      </div>
      {consulta.cargando ? (
        <Esqueleto forma="texto" lineas={2} />
      ) : consulta.error && !consulta.datos ? (
        <div role="alert">{consulta.error.mensaje} <Boton variante="secundario" tamano="sm" alPulsar={() => void consulta.refrescar()}>Reintentar</Boton></div>
      ) : notas.length === 0 ? (
        <p className={css.vacio}>{T.sinNotas}</p>
      ) : (
        <ul className={css.lista}>
          {notas.map((n) => (
            <Nota key={n.id} espacio={p.espacio} nota={n} alEstado={setEstado} mostrarEntidad={p.todas === true} />
          ))}
        </ul>
      )}
    </section>
  );
}
