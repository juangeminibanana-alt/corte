import { ErrorHub } from '../../../datos/errores';
import { fetchCorte } from '../../../nube/servicio';
import { enviarArchivoAndroid } from '../../../plataforma/archivoVideo';

export const BASE = '/api/publicaciones/shop';
export const PARTE = 10 * 1024 * 1024;
export const EXTENSIONES = ['mp4', 'mov', 'webm', 'mkv', 'wmv', 'avi', '3gp', 'flv', 'mpeg', 'mpg'];
export const aceptaVideo = ['video/*', ...EXTENSIONES.map(ext => '.' + ext)].join(',');
type Datos = Record<string, unknown>;

export function validarArchivo(archivo: File): string | null {
  const extension = archivo.name.split('.').pop()?.toLowerCase() ?? '';
  if (!archivo.name.includes('.') || !EXTENSIONES.includes(extension)) return 'Elige un archivo de video compatible.';
  if (archivo.size < 1 || archivo.size > 500 * 1024 * 1024) return 'El video debe tener contenido y pesar hasta 500 MiB.';
  if (archivo.size >= PARTE && !['mp4', 'mov', 'webm'].includes(extension)) return 'Para videos de 10 MiB o más, elige MP4, MOV o WebM.';
  return null;
}

async function leer(respuesta: Response): Promise<Datos> {
  const datos = await respuesta.json().catch(() => null);
  if (!respuesta.ok) {
    const mensaje = typeof datos?.error?.mensaje === 'string' ? datos.error.mensaje : 'CUTGC no pudo completar la operación. Revisa tu conexión.';
    if ([400, 422].includes(respuesta.status) && datos?.error?.codigo === 'parametros_invalidos') {
      throw new ErrorHub('parametros_invalidos', mensaje, respuesta.status);
    }
    throw new Error(mensaje);
  }
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) throw new Error('CUTGC no pudo verificar la respuesta del servidor.');
  return datos as Datos;
}

async function conPlazo<T>(ms: number, ejecutar: (signal: AbortSignal) => Promise<T>, padre?: AbortSignal): Promise<T> {
  const control = new AbortController();
  const cancelar = () => control.abort();
  if (padre?.aborted) throw new Error('Se canceló la carga.');
  padre?.addEventListener('abort', cancelar, { once: true });
  const reloj = setTimeout(cancelar, ms);
  try {
    return await ejecutar(control.signal);
  } catch (e) {
    if (control.signal.aborted) throw new Error(padre?.aborted ? 'Se canceló la carga.' : 'CUTGC tardó demasiado en responder.');
    throw e;
  } finally {
    clearTimeout(reloj);
    padre?.removeEventListener('abort', cancelar);
  }
}

export async function pedir(ruta: string, scope?: string, cuerpo?: Datos, signal?: AbortSignal): Promise<Datos> {
  return conPlazo(60000, async vigente => leer(await fetchCorte(ruta, {
    method: cuerpo === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: vigente,
    headers: { Accept: 'application/json', ...(scope ? { 'X-Corte-Cache-Scope': scope } : {}),
      ...(cuerpo ? { 'Content-Type': 'application/json', 'X-CH-Hub': '1' } : {}) },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  })), signal);
}

export async function obtenerCuenta(): Promise<{ scope: string; permitida: boolean }> {
  const revision = await pedir('/api/cloud/revision');
  const scope = revision.cache_scope;
  if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) throw new Error('Conecta tu cuenta de TikTok Shop en Ajustes.');
  const capacidades = await pedir(BASE + '/capacidades', scope);
  return { scope, permitida: capacidades.scope_concedido === true };
}

export async function subirArchivo(archivo: File, seleccion: string | null, scope: string, progreso: (n: number) => void, signal?: AbortSignal): Promise<string> {
  const error = validarArchivo(archivo);
  if (error) throw new Error(error);
  const ruta = BASE + '/archivo';
  const nombre = 'video.' + archivo.name.split('.').pop()!.toLowerCase();
  const enviar = async (metodo: 'POST' | 'PUT', destino: string, inicio: number, fin: number): Promise<Datos> => conPlazo(300000, async vigente => {
    if (seleccion !== null) return leer(await enviarArchivoAndroid(metodo, destino, archivo, inicio, fin, seleccion, scope, vigente));
    const headers: Record<string, string> = { Accept: 'application/json', 'X-CH-Hub': '1', 'X-Corte-Cache-Scope': scope };
    let body: BodyInit;
    if (metodo === 'POST') {
      const form = new FormData();
      form.append('archivo', archivo, nombre);
      body = form;
    } else {
      headers['Content-Type'] = 'application/octet-stream';
      body = archivo.slice(inicio, fin);
    }
    return leer(await fetch(destino, { method: metodo, credentials: 'same-origin', redirect: 'error', headers, body, signal: vigente }));
  }, signal);
  let respuesta: Datos = {};
  if (archivo.size < PARTE) {
    respuesta = await enviar('POST', ruta, 0, archivo.size);
  } else {
    const carga = await pedir(ruta + '/iniciar', scope, { nombre, bytes: archivo.size }, signal);
    const partes = carga.partes;
    if (typeof carga.carga_id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(carga.carga_id) ||
      typeof partes !== 'number' || !Number.isInteger(partes) || partes < 1 || partes > 100 || Math.ceil(archivo.size / partes) > PARTE) {
      throw new Error('CUTGC no pudo preparar la carga por partes.');
    }
    for (let i = 1; i <= partes; i++) {
      const fin = Math.floor(archivo.size * i / partes);
      respuesta = await enviar('PUT', ruta + '/' + carga.carga_id + '/partes/' + i, Math.floor(archivo.size * (i - 1) / partes), fin);
      if (i < partes && respuesta.recibida !== i) throw new Error('CUTGC no confirmó la carga de una parte del video.');
      progreso(fin / archivo.size);
    }
  }
  if (typeof respuesta.file_id !== 'string' || !respuesta.file_id) throw new Error('TikTok no confirmó la carga del archivo.');
  progreso(1);
  return respuesta.file_id;
}
