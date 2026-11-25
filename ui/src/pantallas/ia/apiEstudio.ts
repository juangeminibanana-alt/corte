import { fetchCorte } from '../../nube/servicio';

export const registro = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
export const texto = (v: unknown): v is string => typeof v === 'string';
export const textoONulo = (v: unknown): v is string | null => v === null || texto(v);
export const entero = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
export const numeroONulo = (v: unknown): v is number | null => v === null || entero(v);
export const instante = (v: unknown): v is number => entero(v) && Math.abs(v) <= 8_640_000_000_000;
export function listaDe<T>(v: unknown, comprobar: (dato: unknown) => dato is T): v is T[] {
  return Array.isArray(v) && v.every(comprobar);
}

export async function solicitarDocumento<T>(
  ruta: string, scope: string | undefined, cuerpo: object | undefined,
  validar: (datos: unknown) => datos is T,
  fallo: (estado: number, codigo: string, mensaje: string) => Error,
): Promise<T> {
  const escritura = cuerpo !== undefined;
  const plazo = AbortSignal.timeout(60_000);
  const respuesta = await fetchCorte(ruta, {
    method: escritura ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    signal: plazo,
    headers: {
      Accept: 'application/json', ...(scope ? { 'X-Corte-Cache-Scope': scope } : {}),
      ...(escritura ? { 'Content-Type': 'application/json', 'X-CH-Hub': '1' } : {}),
    },
    ...(escritura ? { body: JSON.stringify(cuerpo) } : {}),
  }).catch((e: unknown) => {
    if (plazo.aborted || (registro(e) && e.name === 'TimeoutError')) {
      throw fallo(504, 'tiempo_agotado', 'CUTGC tardó demasiado en responder. Vuelve a intentarlo.');
    }
    throw e;
  });
  const datos: unknown = await respuesta.json().catch(() => null);
  if (!respuesta.ok) {
    const detalle = registro(datos) && registro(datos.error) ? datos.error : {};
    throw fallo(respuesta.status, texto(detalle.codigo) ? detalle.codigo : '',
      texto(detalle.mensaje) ? detalle.mensaje : 'No pudimos completar la operación. Revisa tu conexión.');
  }
  if (!validar(datos)) throw fallo(502, 'respuesta_invalida', 'La respuesta de CUTGC está incompleta. Vuelve a intentarlo.');
  return datos;
}
