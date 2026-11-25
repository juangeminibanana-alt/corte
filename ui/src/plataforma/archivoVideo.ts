import { pedirAndroid, puenteAndroid } from './puentes';

export function identificadorArchivo(archivo: File): string | null {
  const android = puenteAndroid();
  if (!android) return null;
  const seleccion = android.identificarVideo?.(archivo.name, archivo.size);
  if (!seleccion) throw new Error('Vuelve a elegir el video en el selector de Android.');
  return seleccion;
}

async function respuestaAndroid(llamar: (id: string) => void, tiempo: number, signal?: AbortSignal | null): Promise<Response> {
  const respuesta = await pedirAndroid('creatorhub-respuesta', llamar, d => {
    if (typeof d.status !== 'number' || typeof d.cuerpo !== 'string') return null;
    return {
      status: d.status,
      cuerpo: d.cuerpo,
      tipo: typeof d.tipo === 'string' ? d.tipo : 'application/json',
      retryAfter: typeof d.retryAfter === 'string' ? d.retryAfter : null,
    };
  }, tiempo, { signal: signal ?? null, rechazarAlVencer: true });
  if (!respuesta || !Number.isInteger(respuesta.status) || respuesta.status < 200 || respuesta.status > 599) {
    throw new Error('El dispositivo no pudo confirmar la respuesta de CUTGC.');
  }
  const headers = new Headers({ 'Content-Type': respuesta.tipo });
  if (respuesta.retryAfter) headers.set('Retry-After', respuesta.retryAfter);
  const sinCuerpo = [204, 205, 304].includes(respuesta.status);
  return new Response(sinCuerpo ? null : respuesta.cuerpo, { status: respuesta.status, headers });
}

export function peticionAndroid(metodo: string, ruta: string, cuerpo: string, signal?: AbortSignal | null): Promise<Response> {
  const android = puenteAndroid();
  if (!android) throw new Error('No se pudo comunicar con CUTGC para Android.');
  const espera = ['/api/native/migrate', '/api/native/sales_notifications'].includes(ruta) ? 90_000 : 30_000;
  return respuestaAndroid(id => android.peticion(metodo, ruta, cuerpo, id), espera, signal);
}

export function peticionConAlcanceAndroid(metodo: string, ruta: string, cuerpo: string, scope: string, signal?: AbortSignal | null): Promise<Response> {
  const android = puenteAndroid();
  if (!android?.peticionConAlcance) throw new Error('Actualiza CUTGC para continuar con esta cuenta.');
  return respuestaAndroid(id => android.peticionConAlcance!(metodo, ruta, cuerpo, id, scope), 60_000, signal);
}

export function enviarArchivoAndroid(metodo: string, ruta: string, archivo: File, inicio: number, fin: number, seleccion: string, scope: string, signal?: AbortSignal | null): Promise<Response> {
  const android = puenteAndroid();
  if (!android?.subirParteVideo) throw new Error('Actualiza CUTGC para poder subir este video.');
  return respuestaAndroid(id => android.subirParteVideo!(metodo, ruta, inicio, fin, archivo.name, id, seleccion, scope), 300_000, signal);
}
