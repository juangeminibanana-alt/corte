import { useEffect, useRef, useState } from 'react';
import { Boton } from '@/componentes';
import { EnlaceConexion } from '../../nube/EnlaceConexion';
import { abrirAutorizacionNube } from '../../nube/entorno';
import { solicitar } from './servicio';
import css from './tendencias.module.css';

interface EstadoConexion {
  configurado: boolean; conectado: boolean; anunciante_id: string | null; anunciantes: string[]; requiere_seleccion: boolean;
}
const base = '/api/tendencias/conexion/';

function estadoValido(datos: Record<string, unknown>): EstadoConexion {
  if (typeof datos.configurado !== 'boolean' || typeof datos.conectado !== 'boolean' || typeof datos.requiere_seleccion !== 'boolean' ||
    !Array.isArray(datos.anunciantes) || !datos.anunciantes.every(a => typeof a === 'string' && /^\d+$/.test(a)) ||
    (datos.anunciante_id !== null && typeof datos.anunciante_id !== 'string')) throw new Error('CUTGC recibió un estado de conexión incompleto.');
  return datos as unknown as EstadoConexion;
}

export function Conexion() {
  const [estado, asignar] = useState<EstadoConexion | null>(null);
  const [cuenta, seleccionar] = useState('');
  const [error, avisar] = useState('');
  const [ocupado, ocupar] = useState(true);
  const operacion = useRef<AbortController | null>(null);
  const ejecutar = async (accion: 'estado' | 'autorizar' | 'elegir') => {
    if (operacion.current) return;
    const control = new AbortController();
    operacion.current = control; ocupar(true); avisar('');
    try {
      const cuerpo = accion === 'estado' ? undefined : accion === 'elegir' ? { advertiser_id: cuenta } : {};
      const datos = await solicitar(base + accion, control.signal, cuerpo);
      if (control.signal.aborted) return;
      if (accion === 'autorizar') {
        if (typeof datos.url !== 'string') throw new Error('CUTGC no recibió la dirección de autorización.');
        await abrirAutorizacionNube(datos.url, true);
      } else {
        const nuevo = estadoValido(datos);
        asignar(nuevo);
        seleccionar(nuevo.anunciante_id ?? (nuevo.anunciantes.length === 1 ? nuevo.anunciantes[0]! : ''));
      }
    } catch (e) {
      if (!control.signal.aborted) avisar(e instanceof Error && !(e instanceof TypeError) ? e.message : 'No se pudo contactar con CUTGC.');
    } finally {
      if (!control.signal.aborted) { operacion.current = null; ocupar(false); }
    }
  };
  useEffect(() => {
    void ejecutar('estado');
    return () => { operacion.current?.abort(); operacion.current = null; };
  }, []);
  return <div className={css.conexion}>
    {!estado && ocupado && <p role="status">Comprobando conexión con TikTok…</p>}
    {estado && <>
      {!estado.configurado && !estado.conectado && <p>El administrador de CUTGC debe configurar la aplicación de TikTok for Business para habilitar esta conexión.</p>}
      {estado.conectado && estado.anunciante_id && <p>Cuenta de anunciante conectada <strong>{estado.anunciante_id}</strong></p>}
      {estado.configurado && !estado.conectado && !estado.requiere_seleccion &&
        <p>En TikTok, elige la cuenta de anunciante y concede el permiso Discovery.</p>}
      {(estado.requiere_seleccion || estado.anunciantes.length > 1) && <>
        <label className={css.campo}>Cuenta de anunciante<select value={cuenta} onChange={e => seleccionar(e.target.value)}>
          <option value="" disabled>Selecciona tu cuenta</option>{estado.anunciantes.map(a => <option key={a}>{a}</option>)}
        </select></label>
        <Boton variante="primario" deshabilitado={ocupado || !cuenta || cuenta === estado.anunciante_id} alPulsar={() => void ejecutar('elegir')}>Usar esta cuenta</Boton>
      </>}
      {estado.configurado && !estado.requiere_seleccion && <EnlaceConexion destino="tendencias" nombre="la conexión de tendencias"><Boton deshabilitado={ocupado} alPulsar={() => void ejecutar('autorizar')}>
        {estado.conectado ? 'Renovar autorización en TikTok' : 'Autorizar en TikTok'}</Boton></EnlaceConexion>}
    </>}
    {error && <p role="alert">{error}</p>}
    {(!estado || !estado.configurado) && !ocupado && <Boton alPulsar={() => void ejecutar('estado')}>Comprobar conexión</Boton>}
    <a href="#/tendencias">Volver al ranking</a>
  </div>;
}
