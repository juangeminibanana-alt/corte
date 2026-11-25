import { infoPlataforma } from '@/plataforma';
import { obtenerTransporte } from '../datos/transporte';
import { ErrorHub } from '../datos/errores';
import { peticionAndroid, peticionConAlcanceAndroid } from '../plataforma/archivoVideo';

/** Android entrega el cuerpo JSON por su puente nativo, fuera del interceptor GET de WebView. */
export async function fetchCorte(ruta: string, init?: RequestInit): Promise<Response> {
  const metodo = (init?.method ?? 'GET').toUpperCase();
  const plataforma = infoPlataforma();
  if (plataforma.plataforma !== 'android') return fetch(ruta, init);
  init?.signal?.throwIfAborted();
  const scope = new Headers(init?.headers).get('X-Corte-Cache-Scope');
  if (scope !== null) {
    if (!ruta.startsWith('/api/') || ruta.startsWith('//') || !/^[0-9a-f]{64}$/.test(scope)) throw new Error('Cuenta o ruta de CUTGC no válida.');
    if (init?.body != null && typeof init.body !== 'string') throw new Error('La petición de CUTGC debe contener datos JSON.');
    return peticionConAlcanceAndroid(metodo, ruta, (init?.body as string | undefined) ?? '', scope, init?.signal);
  }
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(metodo)) return fetch(ruta, init);
  if (!ruta.startsWith('/api/') || ruta.startsWith('//')) throw new Error('Ruta de CUTGC no válida.');
  if (plataforma.tiene_puente) {
    if (init?.body != null && typeof init.body !== 'string') throw new Error('La petición de CUTGC debe contener datos JSON.');
    return peticionAndroid(metodo, ruta, init?.body ?? '', init?.signal);
  }
  // La simulación Android de desarrollo usa el transporte de la demo.
  const cuerpo: unknown = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
  try {
    const transporte = await obtenerTransporte();
    const resultado = await transporte.pedir(metodo as 'POST' | 'PATCH' | 'PUT' | 'DELETE', ruta, cuerpo);
    return new Response(JSON.stringify(resultado ?? {}), { headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    if (!(e instanceof ErrorHub)) throw e;
    return new Response(JSON.stringify({ error: { codigo: e.codigo, mensaje: e.mensaje } }), { status: e.http >= 400 && e.http <= 599 ? e.http : 503, headers: { 'Content-Type': 'application/json' } });
  }
}
