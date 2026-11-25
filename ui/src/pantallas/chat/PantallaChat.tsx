import { useCallback, useEffect, useRef, useState } from 'react';
import { Pantalla, navegar, useRuta } from '@/app';
import { useClaseAncho } from '../../app/entornoUi';
import { useSesion } from '@/datos';
import { nuevoId } from '@/dominio';
import { Conversacion } from './Conversacion';
import { Historial } from './Historial';
import { cuentaChat, listarChats, mensajeFallo, type Pagina } from './servicio';
import css from './chat.module.css';

const esId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Espacio({ cuenta, errorCuenta, cargandoCuenta, verificarCuenta }: {
  cuenta: string; errorCuenta: string; cargandoCuenta: boolean; verificarCuenta: () => void;
}) {
  const ruta = useRuta(), compacto = useClaseAncho() === 'compacta';
  const consulta = ruta.consulta.get('c') ?? '', producto = ruta.consulta.get('producto') ?? '';
  const [proveedor, setProveedor] = useState<Pagina['proveedor']>();
  const [intento, recargar] = useState(0), [errorEntrada, setErrorEntrada] = useState('');
  useEffect(() => {
    if (!cuenta) return;
    let vigente = true;
    setErrorEntrada('');
    void listarChats(cuenta).then(pagina => {
      if (vigente) setProveedor(pagina.proveedor);
    }).catch(e => { if (vigente) setErrorEntrada(mensajeFallo(e)); });
    return () => { vigente = false; };
  }, [cuenta, intento]);
  const actual = esId.test(consulta) ? consulta : '';
  const productoInicial = /^\d{1,25}$/.test(producto) ? producto : null;
  const [borrador, setBorrador] = useState(() => ({ id: nuevoId(), producto: productoInicial }));
  const [historial, mostrarHistorial] = useState(false);
  const [version, setVersion] = useState(0);
  const cerrarHistorial = useCallback(() => mostrarHistorial(false), []);
  if (!actual && productoInicial !== borrador.producto) setBorrador({ id: nuevoId(), producto: productoInicial });
  const id = actual || borrador.id;
  function empezar() {
    mostrarHistorial(false); navegar('/chat'); setBorrador({ id: nuevoId(), producto: null });
  }
  function guardarRuta() {
    if (!actual) {
      navegar('/chat?c=' + id, { reemplazar: true });
      setBorrador({ id: nuevoId(), producto: null });
    }
    setVersion(n => n + 1);
  }
  return <div className={css.espacio} data-historial={historial ? 'abierto' : 'cerrado'}>
    {historial && <Historial key={version} scope={cuenta} activo={actual} proveedor={proveedor}
      nuevo={empezar} abrir={h => { mostrarHistorial(false); navegar('/chat?c=' + h); }} cerrar={cerrarHistorial} />}
    <Conversacion key={id} scope={cuenta} id={id} existe={!!actual} productoInicial={productoInicial}
      historial={historial} compacto={compacto} menu={() => mostrarHistorial(v => !v)} nuevo={empezar} guardarRuta={guardarRuta} proveedor={proveedor}
      verificarCuenta={errorEntrada && !errorCuenta ? () => recargar(n => n + 1) : verificarCuenta}
      errorCuenta={errorCuenta || errorEntrada} cargandoCuenta={cargandoCuenta} />
  </div>;
}
export function PantallaChat() {
  const [cuenta, setCuenta] = useState(''), [cargando, setCargando] = useState(true), [error, setError] = useState('');
  const anterior = useRef(''), peticion = useRef(0);
  const sesion = useSesion(), identidad = sesion.datos?.cuenta?.username;
  const ultimaIdentidad = useRef(identidad);
  const verificar = useCallback(async () => {
    const numero = ++peticion.current;
    try {
      const alcance = await cuentaChat();
      if (numero !== peticion.current) return;
      if (anterior.current && anterior.current !== alcance) navegar('/chat', { reemplazar: true });
      anterior.current = alcance;
      setCuenta(alcance); setError('');
    } catch (e) {
      if (numero === peticion.current) { setCuenta(''); setError(mensajeFallo(e)); }
    } finally { if (numero === peticion.current) setCargando(false); }
  }, []);
  useEffect(() => {
    if (ultimaIdentidad.current !== identidad) {
      ultimaIdentidad.current = identidad; setCuenta(''); setCargando(true);
    }
    void verificar();
    const visible = () => { if (!document.hidden) void verificar(); };
    const salir = () => { ++peticion.current; anterior.current = ''; setCuenta(''); setError('Inicia sesión para abrir tu chat.'); navegar('/chat', { reemplazar: true }); };
    document.addEventListener('visibilitychange', visible); window.addEventListener('focus', verificar);
    window.addEventListener('corte:sesion-cerrada', salir);
    return () => { ++peticion.current; document.removeEventListener('visibilitychange', visible); window.removeEventListener('focus', verificar); window.removeEventListener('corte:sesion-cerrada', salir); };
  }, [identidad, verificar]);
  return <Pantalla titulo="Chat IA" lista={!cargando} className={css.pantalla!}>
    <Espacio key={cuenta} cuenta={cuenta} errorCuenta={error} cargandoCuenta={cargando} verificarCuenta={() => void verificar()} />
  </Pantalla>;
}
