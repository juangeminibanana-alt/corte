import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Boton, Interruptor } from '@/componentes';
import { avisosVentasNativos, type EstadoAvisosVentas } from '../../nube/clienteNativo';
import { Aviso, FilaLibre, Grupo } from './piezas';
import css from './ajustes.module.css';

export function AvisosVentasNativos({ android }: { android: boolean }): ReactElement {
  const [estado, setEstado] = useState<EstadoAvisosVentas | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const pendiente = useRef<symbol | null>(null);
  const consultar = useCallback(async (activar?: boolean): Promise<void> => {
    if (pendiente.current !== null) return;
    const turno = Symbol();
    pendiente.current = turno;
    setOcupado(true);
    setError('');
    try {
      const respuesta = await avisosVentasNativos(activar);
      if (turno === pendiente.current) setEstado(respuesta);
    } catch (e) {
      if (turno === pendiente.current) {
        setEstado(null);
        setError(e instanceof Error ? e.message : 'No pudimos comprobar los avisos en este dispositivo.');
      }
    } finally {
      if (turno === pendiente.current) { pendiente.current = null; setOcupado(false); }
    }
  }, []);
  useEffect(() => {
    void consultar();
    const alVolver = (): void => { if (document.visibilityState === 'visible') void consultar(); };
    document.addEventListener('visibilitychange', alVolver);
    return () => { pendiente.current = null; document.removeEventListener('visibilitychange', alVolver); };
  }, [consultar]);
  return <Grupo titulo="Avisos de ventas">
    <FilaLibre>
      {estado?.supported && <Interruptor etiqueta="Una notificación por cada venta nueva"
        descripcion={android ? 'Recibe los avisos aunque CUTGC esté cerrada.' : 'Al cerrar la ventana, CUTGC sigue en la bandeja. «Salir» detiene los avisos.'}
        activo={estado.enabled} deshabilitado={ocupado} alCambiar={(activo) => void consultar(activo)} />}
      {estado?.supported && <p className={css.filaDesc}>Se avisa cuando TikTok reporta un pedido pagado. Los avisos empiezan con las ventas nuevas.</p>}
      {estado?.supported && estado.permission === 'denegado' && <Aviso tono="atencion">Permite las notificaciones de CUTGC en los ajustes del dispositivo.</Aviso>}
      {estado && !estado.supported && <p className={css.filaDesc}>Los avisos de venta no están disponibles en este dispositivo.</p>}
      {ocupado && !estado && <p role="status" className={css.filaDesc}>Comprobando los avisos de este dispositivo…</p>}
      {error && <Aviso tono="critico" vivo acciones={<Boton variante="secundario" tamano="sm" alPulsar={() => void consultar()}>Volver a comprobar</Boton>}>{error}</Aviso>}
    </FilaLibre>
  </Grupo>;
}
