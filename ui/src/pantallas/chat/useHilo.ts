import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { nuevoId } from '@/dominio';
import { abrirChat, enviarMensaje, FalloChat, mensajeFallo, type Chat, type Envio, type Pendiente } from './servicio';

/** La ruta monta una instancia por cuenta y conversación. Las respuestas tardías pertenecen a esa instancia. */
export function useHilo(scope: string, id: string, existe: boolean, guardarRuta: () => void, verificarCuenta: () => void,
  devolverBorrador: (envio: Envio) => void, conCodex: boolean) {
  const [existente] = useState(existe);
  const [chat, setChat] = useState<Chat | null>(null), [local, setLocal] = useState<Pendiente | null>(null);
  const [cargando, setCargando] = useState(existente), [falloLectura, setFalloLectura] = useState(false);
  const [intento, setIntento] = useState(0), [enviando, setEnviando] = useState(false), [error, setError] = useState('');
  const vivo = useRef(false), bloqueo = useRef(false), recuperar = useRef<Envio | null>(null);
  const generacionEnvio = useRef(0);
  const pendiente = local ?? chat?.pendiente ?? null;
  const guardado = existente || !!chat;
  const estado = pendiente?.estado, solicitud = pendiente?.solicitud_id, soloLocal = !!local;
  const revision = chat?.revision ?? 0;
  const guardarRutaRecuperada = useEffectEvent(guardarRuta);
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);
  useEffect(() => {
    if ((!existente && intento === 0) || !scope) return;
    let actual = true;
    setCargando(true); setFalloLectura(false); setError('');
    void abrirChat(scope, id).then(h => { if (actual) setChat(h); })
      .catch(e => { if (actual) { setError(mensajeFallo(e)); setFalloLectura(true); } })
      .finally(() => { if (actual) setCargando(false); });
    return () => { actual = false; };
  }, [existente, id, scope, intento]);

  // Un mismo lector observa la cola y los turnos que llegan desde Codex u otro dispositivo.
  useEffect(() => {
    if (!scope || cargando || falloLectura || enviando) return;
    const procesando = estado === 'procesando';
    if (!procesando && !(conCodex && (guardado || soloLocal))) return;
    let activo = true, consultando = false, vueltas = 0, timer: number;
    function programar(ms: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(refrescar, ms);
    }
    async function refrescar() {
      if (!activo || consultando || bloqueo.current || (conCodex && document.hidden)) return;
      window.clearTimeout(timer);
      consultando = true;
      const generacion = generacionEnvio.current;
      try {
        const h = await abrirChat(scope, id);
        if (!activo || generacion !== generacionEnvio.current || bloqueo.current || h.revision < revision) return;
        const mismaPendiente = !!solicitud && h.pendiente?.solicitud_id === solicitud;
        const completada = !!solicitud && h.mensajes.some(m => m.rol === 'asistente' && m.solicitud_id === solicitud);
        // Un GET anterior a la aceptación de un POST ambiguo no puede descartar su texto ni su id de reintento.
        if (solicitud && !mismaPendiente && !completada) return;
        if (soloLocal || h.revision > revision || h.pendiente?.estado !== estado || completada) setChat(h);
        if (soloLocal) {
          setLocal(null);
          if (!guardado) guardarRutaRecuperada();
        }
        if (completada || (mismaPendiente && h.pendiente?.estado === 'procesando')) {
          setError('');
          if (completada && recuperar.current?.solicitud_id === solicitud) recuperar.current = null;
        } else if (mismaPendiente && procesando) setError('No se pudo terminar la respuesta.');
      } catch { /* Una desconexión conserva el estado hasta la siguiente lectura. */ }
      finally {
        consultando = false;
        if (activo && generacion === generacionEnvio.current) {
          vueltas++;
          if (conCodex || vueltas < 26) programar(procesando ? (vueltas < 12 ? 3000 : 10000) : 15000);
          else setError('La respuesta sigue pendiente. Puedes volver a consultarla.');
        }
      }
    }
    programar(procesando ? 2000 : 15000);
    if (conCodex) {
      document.addEventListener('visibilitychange', refrescar);
      window.addEventListener('focus', refrescar);
    }
    return () => {
      activo = false; window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refrescar);
      window.removeEventListener('focus', refrescar);
    };
  }, [scope, id, guardado, conCodex, enviando, estado, solicitud, soloLocal, revision, cargando, falloLectura]);

  async function ejecutar(envio: Envio) {
    if (!scope || bloqueo.current) return;
    generacionEnvio.current++;
    bloqueo.current = true; recuperar.current = envio; setEnviando(true); setError('');
    setLocal({ solicitud_id: envio.solicitud_id, texto: envio.texto, producto_id: envio.producto_id ?? null, estado: 'procesando' });
    try {
      const h = await enviarMensaje(scope, id, envio);
      if (vivo.current) { setChat(h); setLocal(null); recuperar.current = null; guardarRuta(); }
    } catch (e) {
      if (!vivo.current) {
        setLocal({ solicitud_id: envio.solicitud_id, texto: envio.texto, producto_id: envio.producto_id ?? null, estado: 'fallido' });
        setError(mensajeFallo(e));
        return;
      }
      if (e instanceof FalloChat && [401, 403].includes(e.status)) { verificarCuenta(); }
      let vigente: Chat | null = null;
      try { vigente = await abrirChat(scope, id); } catch { /* El primer turno pudo no haber llegado. */ }
      if (!vivo.current) return;
      if (vigente) { setChat(vigente); guardarRuta(); }
      if (vigente?.mensajes.some(m => m.rol === 'asistente' && m.solicitud_id === envio.solicitud_id)) {
        setLocal(null); recuperar.current = null; return;
      }
      if (vigente?.pendiente) {
        setLocal(null);
        if (vigente.pendiente.solicitud_id !== envio.solicitud_id) {
          recuperar.current = null; devolverBorrador(envio);
        }
      } else if (e instanceof FalloChat && [400, 404, 413, 422].includes(e.status)) {
        setLocal(null); recuperar.current = null; devolverBorrador(envio);
      } else {
        // Si cambió la revisión, el usuario puede volver a enviar la idea sobre la conversación actual.
        if (vigente && vigente.revision !== envio.revision) recuperar.current = { ...envio, revision: vigente.revision, solicitud_id: nuevoId() };
        const guardado = recuperar.current ?? envio;
        setLocal({ solicitud_id: guardado.solicitud_id, texto: guardado.texto, producto_id: guardado.producto_id ?? null, estado: 'fallido' });
      }
      setError(mensajeFallo(e));
    } finally { bloqueo.current = false; setEnviando(false); }
  }
  function enviar(texto: string, producto: string | null) {
    if (!scope || !texto.trim() || texto.trim().length > 4000 || bloqueo.current || pendiente || falloLectura || cargando) return false;
    void ejecutar({ solicitud_id: nuevoId(), revision: chat?.revision ?? 0, texto: texto.trim(), producto_id: producto });
    return true;
  }
  function reintentar() {
    if (!pendiente || bloqueo.current) return;
    const guardado = recuperar.current;
    void ejecutar(guardado?.solicitud_id === pendiente.solicitud_id ? guardado : {
      solicitud_id: pendiente.solicitud_id, revision: chat?.revision ?? 0, texto: pendiente.texto, producto_id: pendiente.producto_id,
    });
  }
  return { chat, pendiente, cargando, falloLectura, enviando, error, enviar, reintentar, recargar: () => setIntento(n => n + 1) };
}
