import { useState } from 'react';
import { Boton, Icono, Modal } from '@/componentes';
import { FotoBase } from '../../componentes/Foto';
import { fecha, pesos, type CambioPlan, type Guion, type PlanIA, type PrendaIA } from './servicio';
import css from './estudio.module.css';

type Accion = (accion: CambioPlan) => Promise<boolean>;

function Editor({ prenda, guardar, ocupado, cerrar, aviso }: {
  prenda: PrendaIA; guardar: Accion; ocupado: boolean; cerrar: () => void; aviso: string;
}) {
  const [base] = useState(prenda.guion);
  const [gancho, setGancho] = useState(base.gancho), [tomas, setTomas] = useState(base.tomas.join('\n'));
  const [texto, setTexto] = useState(base.texto), [descripcion, setDescripcion] = useState(base.descripcion);
  const [validacion, setValidacion] = useState('');
  const enviar = async () => {
    const guion: Guion = { gancho: gancho.trim(), tomas: tomas.split('\n').map(t => t.trim()).filter(Boolean), texto: texto.trim(), descripcion: descripcion.trim() };
    if (!guion.gancho || !guion.tomas.length || !guion.texto || !guion.descripcion) { setValidacion('Completa los cuatro campos y añade al menos una toma.'); return; }
    if (guion.tomas.length > 8 || guion.tomas.some(t => t.length > 400)) { setValidacion('Puedes guardar hasta 8 tomas de 400 caracteres cada una.'); return; }
    setValidacion('');
    if (await guardar({ accion: 'editar', producto_id: prenda.producto_id, guion })) cerrar();
  };
  return <Modal abierto titulo="Editar guion" descripcion={prenda.nombre} ancho={640} completoEnCompacta alCerrar={() => { if (!ocupado) cerrar(); }}
    pie={<><Boton variante="fantasma" deshabilitado={ocupado} alPulsar={cerrar}>Cancelar</Boton>
      <Boton variante="primario" cargando={ocupado} alPulsar={() => void enviar()}>Guardar guion</Boton></>}>
    <div className={css.editor}>
      <label>Gancho inicial<textarea rows={2} maxLength={300} disabled={ocupado} value={gancho} onChange={e => setGancho(e.target.value)} /></label>
      <label>Tomas <span>Una por línea</span><textarea rows={4} disabled={ocupado} value={tomas} onChange={e => setTomas(e.target.value)} /></label>
      <label>Texto para decir en cámara<textarea rows={4} maxLength={4000} disabled={ocupado} value={texto} onChange={e => setTexto(e.target.value)} /></label>
      <label>Descripción para TikTok<textarea rows={3} maxLength={2000} disabled={ocupado} value={descripcion} onChange={e => setDescripcion(e.target.value)} /></label>
      {(validacion || aviso) && <p className={css.error} role="alert">{validacion || aviso}</p>}
    </div>
  </Modal>;
}

function Sustitucion({ prenda, alternativas, guardar, ocupado, cerrar, aviso }: {
  prenda: PrendaIA; alternativas: PrendaIA[]; guardar: Accion; ocupado: boolean; cerrar: () => void; aviso: string;
}) {
  const [seleccion, seleccionar] = useState('');
  async function sustituir() {
    if (seleccion && await guardar({ accion: 'sustituir', producto_id: prenda.producto_id, reemplazo_id: seleccion })) cerrar();
  }
  return <Modal abierto titulo="Cambiar prenda" descripcion={'Elige qué grabar en lugar de ' + prenda.nombre + '.'} ancho={560} alCerrar={() => { if (!ocupado) cerrar(); }}
    pie={<><Boton variante="fantasma" alPulsar={cerrar} deshabilitado={ocupado}>Cancelar</Boton>
      <Boton variante="primario" alPulsar={() => void sustituir()} deshabilitado={!seleccion} cargando={ocupado}>Usar esta prenda</Boton></>}>
    <fieldset className={css.alternativas} disabled={ocupado}><legend>Alternativas del plan</legend>
      {alternativas.map(p => <label key={p.producto_id}><input type="radio" name="ia-sustitucion" checked={seleccion === p.producto_id} onChange={() => seleccionar(p.producto_id)} />
        <span><strong>{p.nombre}</strong><small>{p.motivo}</small></span></label>)}
    </fieldset>{aviso && <p className={css.error} role="alert">{aviso}</p>}
  </Modal>;
}

export function Prenda({ prenda, plan, guardar, ocupado, aviso, limpiarAviso }: {
  prenda: PrendaIA; plan: PlanIA; guardar: Accion; ocupado: boolean; aviso: string; limpiarAviso: () => void;
}) {
  const [dialogo, setDialogo] = useState<'editar' | 'sustituir' | null>(null);
  const abrir = (tipo: 'editar' | 'sustituir') => { limpiarAviso(); setDialogo(tipo); };
  const ev = prenda.evidencia;
  return <article className={css.tarjeta} aria-label={prenda.nombre}>
    <div className={css.resumenPrenda}>
      <div className={css.foto}><FotoBase url={prenda.imagen} alt="" anchoCss={144} llenar radio="md" respaldo={<span className={css.fotoVacia}><Icono nombre="Shirt" tamano={24} /></span>} /></div>
      <div className={css.identidadPrenda}><span className={css.tipo}><Icono nombre={prenda.tipo === 'muestra' ? 'Package' : 'TrendingUp'} tamano={16} />{prenda.tipo === 'muestra' ? 'Muestra' : 'Producto con ventas'}</span>
        <h3>{prenda.nombre}</h3><p>{prenda.motivo}</p>
        <div className={css.indicadores}>
          {ev.pedidos != null && <span>{ev.pedidos} {ev.pedidos === 1 ? 'pedido' : 'pedidos'}</span>}
          {ev.comision_liquidada_centavos != null && <span>{pesos(ev.comision_liquidada_centavos)} liquidados</span>}
          {ev.fecha_limite_at != null && <span>Vence el {fecha(ev.fecha_limite_at)}</span>}
        </div>
      </div>
    </div>
    <details className={css.guion}><summary><Icono nombre="Clapperboard" tamano={18} /><span>Ver guion y tomas</span><Icono nombre="ChevronDown" tamano={16} /></summary>
      <div className={css.lecturaGuion}><h4>Gancho inicial</h4><p>{prenda.guion.gancho}</p>
        <h4>Tomas</h4><ol>{prenda.guion.tomas.map((t, i) => <li key={i}>{t}</li>)}</ol>
        <h4>Texto para decir en cámara</h4><p>{prenda.guion.texto}</p><h4>Descripción para TikTok</h4><p>{prenda.guion.descripcion}</p></div>
    </details>
    <div className={css.acciones}>
      {plan.estado === 'borrador' ? <>
        <Boton icono="Pencil" deshabilitado={ocupado} alPulsar={() => abrir('editar')}>Editar guion</Boton>
        {plan.alternativas.length > 0 && <Boton variante="fantasma" icono="RefreshCw" deshabilitado={ocupado} alPulsar={() => abrir('sustituir')}>Cambiar prenda</Boton>}
      </> : <>
        {prenda.grabada ? <span className={css.grabada}><Icono nombre="CircleCheckBig" tamano={18} /> Grabada</span> :
          <Boton icono="Camera" deshabilitado={ocupado} alPulsar={() => void guardar({ accion: 'grabada', producto_id: prenda.producto_id })}>Marcar como grabada</Boton>}
        <a className={css.enlace} href={'#/videos/publicar?' + new URLSearchParams({ producto: prenda.producto_id, plan: plan.id })}>Preparar publicación <Icono nombre="ArrowRight" tamano={16} /></a>
      </>}
      <a className={css.enlace} href={'#/chat?' + new URLSearchParams({ producto: prenda.producto_id })}><Icono nombre="MessageCircle" tamano={16} />Conversar sobre esta prenda</a>
    </div>
    {dialogo === 'editar' && <Editor prenda={prenda} guardar={guardar} ocupado={ocupado} cerrar={() => setDialogo(null)} aviso={aviso} />}
    {dialogo === 'sustituir' && <Sustitucion prenda={prenda} alternativas={plan.alternativas} guardar={guardar} ocupado={ocupado} cerrar={() => setDialogo(null)} aviso={aviso} />}
  </article>;
}
