import { useEffect, useState } from 'react';
import { Boton } from '@/componentes';
import { errorLegible, fecha, pesos, resultadosPlan, type ResultadoIA, type PlanIA } from './servicio';
import css from './estudio.module.css';

const estados: Record<ResultadoIA['estado'], string> = {
  sin_publicar: 'Sin publicación vinculada', programada: 'Programada', en_revision: 'En revisión',
  cancelada: 'Programación cancelada', fallida: 'El envío falló', en_curso: 'Seguimiento en curso', completo: 'Período completo',
};
function SiguienteGrabacion({ filas, plan, dias, probar }: { filas: ResultadoIA[]; plan: PlanIA; dias: number; probar: (id: string) => void }) {
  const completos = filas.filter(f => f.estado === 'completo' && f.pedidos !== null && plan.propuestas.some(p => p.producto_id === f.producto_id));
  const mejor = completos.sort((a, b) => (b.comision_liquidada_centavos ?? 0) - (a.comision_liquidada_centavos ?? 0) || (b.pedidos ?? 0) - (a.pedidos ?? 0))[0];
  const prenda = mejor && plan.propuestas.find(p => p.producto_id === mejor.producto_id);
  if (mejor && prenda) return <div className={css.sugerencia}><h3>Tu siguiente grabación</h3>
    <p>El video de {prenda.nombre} cerró sus primeros {dias} días con {mejor.pedidos} {mejor.pedidos === 1 ? 'pedido atribuido' : 'pedidos atribuidos'}.
      {' '}{mejor.pedidos ? 'Graba otra versión de la demostración cambiando solo el gancho para comparar las dos aperturas.' : 'Prueba abrir con el producto en uso y conserva el resto del guion para comparar el resultado.'}</p>
    <Boton icono="Clapperboard" alPulsar={() => probar(prenda.producto_id)}>Probar otra versión</Boton></div>;
  const fin = filas.filter(f => f.estado === 'en_curso' && f.hasta_at !== null).map(f => f.hasta_at!).sort((a, b) => a - b)[0];
  return <p className={css.nota}>{fin ? 'La próxima ventana de seguimiento termina el ' + fecha(fin) + '. Revisa entonces qué grabación repetir.' :
    'Podrás comparar qué grabar de nuevo cuando una publicación vinculada complete ' + dias + ' días y lleguen sus pedidos atribuidos.'}</p>;
}
export function Seguimiento({ plan, scope, probar }: { plan: PlanIA; scope: string; probar: (id: string) => void }) {
  const [dias, setDias] = useState<7 | 14>(7), [intento, setIntento] = useState(0);
  const [filas, setFilas] = useState<ResultadoIA[] | null>(null), [error, setError] = useState('');
  useEffect(() => {
    let vivo = true;
    setFilas(null); setError('');
    void resultadosPlan(scope, plan.id, dias).then(r => { if (vivo) setFilas(r); })
      .catch(e => { if (vivo) setError(errorLegible(e)); });
    return () => { vivo = false; };
  }, [scope, plan.id, dias, intento]);
  return <section className={css.seguimiento} aria-labelledby="ia-seguimiento">
    <div className={css.cabeceraSeccion}><h2 id="ia-seguimiento">Resultados de los videos</h2>
      <label className={css.periodo}>Período<select value={dias} onChange={e => setDias(e.target.value === '14' ? 14 : 7)}><option value="7">7 días</option><option value="14">14 días</option></select></label></div>
    <p className={css.nota}>Pedidos y comisiones atribuidos al video durante los primeros {dias} días desde su publicación.</p>
    {error ? <div className={css.acciones}><p role="alert">{error}</p><Boton alPulsar={() => setIntento(n => n + 1)}>Reintentar</Boton></div>
      : filas === null ? <p role="status">Consultando resultados…</p> : filas.length === 0 ? <p>Todavía no hay publicaciones vinculadas a este plan.</p> :
      <ul className={css.listaResultados}>{filas.map((f, i) => <li key={f.video_id ?? f.producto_id + '-' + i}>
        <div><strong>{plan.propuestas.find(p => p.producto_id === f.producto_id)?.nombre ?? 'Prenda del plan'}</strong><p>{estados[f.estado]}{f.desde_at ? ' · Desde el ' + fecha(f.desde_at) : ''}</p></div>
        {f.pedidos !== null && <dl><div><dt>Pedidos</dt><dd>{f.pedidos}</dd></div>
          <div><dt>Comisión estimada</dt><dd>{f.comision_estimada_centavos === null ? 'Por confirmar' : pesos(f.comision_estimada_centavos)}</dd></div>
          <div><dt>Comisión liquidada</dt><dd>{f.comision_liquidada_centavos === null ? 'Por confirmar' : pesos(f.comision_liquidada_centavos)}</dd></div></dl>}
      </li>)}</ul>}
    {filas !== null && !error && <SiguienteGrabacion filas={filas} plan={plan} dias={dias} probar={probar} />}
  </section>;
}
