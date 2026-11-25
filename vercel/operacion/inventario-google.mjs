/** Operación del build. No se empaqueta en el cliente, el middleware ni las funciones. */
import {coincideRecurso} from '../backend/recursos-fijados.mjs';

const proyecto = 'e-book-21589';
const numero = '1026985150312';
const zona = 'us-central1-a';
const equipo = 'juangeminibanana-5511';
const sujeto = `owner:${equipo}:project:cutgc-estudio:environment:production`;
const proveedor = `//iam.googleapis.com/projects/${numero}/locations/global/workloadIdentityPools/cutgc-vercel-lectura/providers/cutgc-produccion`;
const cuenta = `cutgc-vercel-lectura@${proyecto}.iam.gserviceaccount.com`;
const alcanceGoogle = 'https://www.googleapis.com/auth/cloud-platform';
const alcanceCompute = 'https://www.googleapis.com/auth/compute.readonly';
const compute = `https://compute.googleapis.com/compute/v1/projects/${proyecto}/zones/${zona}`;
const secretos = `https://secretmanager.googleapis.com/v1/projects/${proyecto}/secrets`;
const maxRespuesta = 32 * 1024;

function identidad(env, ahora) {
  if (typeof window !== 'undefined' || env.VERCEL !== '1' || env.CI !== '1' || env.VERCEL_ENV !== 'production' ||
      !coincideRecurso(env.VERCEL_PROJECT_ID, 'proyecto') || !/^dpl_[a-zA-Z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID || '')) {
    throw new Error('El inventario requiere una compilación de producción del proyecto CUTGC en Vercel.');
  }
  const token = env.VERCEL_OIDC_TOKEN;
  try {
    if (typeof token !== 'string' || token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error();
    const [encabezado, carga] = token.split('.').map(parte => Buffer.from(parte, 'base64url'));
    const {alg} = JSON.parse(encabezado);
    const c = JSON.parse(carga);
    const segundos = Math.floor(ahora / 1000);
    if (alg !== 'RS256' || c.iss !== `https://oidc.vercel.com/${equipo}` || c.aud !== `https://vercel.com/${equipo}` ||
        !coincideRecurso(c.owner_id, 'equipo') || !coincideRecurso(c.project_id, 'proyecto') || c.environment !== 'production' || c.sub !== sujeto ||
        !Number.isSafeInteger(c.exp) || c.exp <= segundos || !Number.isSafeInteger(c.iat) || c.iat > segundos + 60 ||
        c.exp <= c.iat || c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > segundos + 60)) throw Error();
  } catch {
    throw new Error('La identidad OIDC de compilación está ausente, vencida o fuera del proyecto de producción.');
  }
  return token;
}

async function leerJson(respuesta) {
  if (!respuesta.headers.get('content-type')?.toLowerCase().includes('application/json') || !respuesta.body) throw Error();
  const lector = respuesta.body.getReader();
  const trozos = [];
  let bytes = 0;
  try {
    while (true) {
      const {done, value} = await lector.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxRespuesta) throw Error();
      trozos.push(value);
    }
    return JSON.parse(Buffer.concat(trozos).toString('utf8'));
  } finally {
    await lector.cancel().catch(() => {});
    lector.releaseLock();
  }
}

async function solicitar(fetchImpl, operacion, url, token, body) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  let respuesta;
  let codigoSts;
  try {
    respuesta = await fetchImpl(url, {method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000)});
    if (respuesta.ok) return {datos: await leerJson(respuesta)};
    if (url === 'https://sts.googleapis.com/v1/token') {
      // Un código OAuth público ayuda a distinguir problemas de proveedor y de identidad.
      // No registrar error_description ni detalles del token en los logs de compilación.
      const fallo = await leerJson(respuesta).catch(() => null);
      if (['invalid_target', 'invalid_grant', 'invalid_request', 'unauthorized_client', 'access_denied'].includes(fallo?.error)) {
        codigoSts = fallo.error;
      }
    }
    await respuesta.body?.cancel().catch(() => {});
  } catch {
    throw new Error(`${operacion}: no se recibió una respuesta JSON válida de Google dentro del plazo.`);
  }
  if (!body && [403, 404].includes(respuesta.status)) return {estadoHttp: respuesta.status};
  throw new Error(`${operacion}: Google respondió HTTP ${respuesta.status}${codigoSts ? ` (${codigoSts})` : ''}.`);
}

function tokenValido(s) {
  return typeof s === 'string' && s.length > 0 && s.length <= 16384 && /^[\x21-\x7e]+$/.test(s);
}

async function delegar(fetchImpl, sts, scope, ahora) {
  const {datos} = await solicitar(fetchImpl, 'Delegación de la cuenta de lectura',
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${cuenta}:generateAccessToken`, sts,
    {scope: [scope], lifetime: '300s'});
  const expira = Date.parse(datos?.expireTime);
  if (!tokenValido(datos?.accessToken) || !Number.isFinite(expira) || expira <= ahora || expira > ahora + 360_000) {
    throw new Error('Google devolvió una credencial temporal no válida para la lectura.');
  }
  return datos.accessToken;
}

const estadosVm = new Set(['PROVISIONING', 'STAGING', 'RUNNING', 'STOPPING', 'SUSPENDING', 'SUSPENDED', 'REPAIRING', 'TERMINATED', 'PENDING', 'PENDING_STOP']);
const estadosDisco = new Set(['CREATING', 'RESTORING', 'FAILED', 'READY', 'DELETING']);

function estadoRecurso(tipo, nombre, datos) {
  if (!datos || typeof datos !== 'object') throw Error();
  if (tipo === 'secreto') {
    if (![proyecto, numero].some(p => datos.name === `projects/${p}/secrets/${nombre}`) ||
        typeof datos.createTime !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(datos.createTime) ||
        !Number.isFinite(Date.parse(datos.createTime))) throw Error();
    return {estado: 'existe', creado: new Date(datos.createTime).toISOString()};
  }
  if (datos.name !== nombre || !(tipo === 'vm' ? estadosVm : estadosDisco).has(datos.status)) throw Error();
  if (tipo === 'vm') return {estado: datos.status};
  if (!/^[0-9]{1,12}$/.test(String(datos.sizeGb)) || Number(datos.sizeGb) <= 0) throw Error();
  return {estado: datos.status, capacidadGb: Number(datos.sizeGb)};
}

async function recurso(fetchImpl, tipo, nombre, url, token) {
  const r = await solicitar(fetchImpl, `Lectura de ${nombre}`, url, token);
  if (r.estadoHttp === 403) return {estado: 'acceso denegado', http: 403};
  if (r.estadoHttp === 404) return {estado: 'no encontrado', http: 404};
  try {
    return estadoRecurso(tipo, nombre, r.datos);
  } catch {
    throw new Error(`Los metadatos devueltos para ${nombre} no coinciden con el recurso esperado.`);
  }
}

export async function ejecutarInventarioDeBuild({entorno = process.env, fetchImpl = globalThis.fetch,
  reloj = Date.now, informar = linea => console.log(linea)} = {}) {
  if (entorno.CUTGC_INVENTARIO_GOOGLE !== '1') return null;
  const oidc = identidad(entorno, reloj());
  const {datos} = await solicitar(fetchImpl, 'Federación de la identidad', 'https://sts.googleapis.com/v1/token', null, {
    audience: proveedor, grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
    requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token', scope: alcanceGoogle,
    subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt', subjectToken: oidc,
  });
  if (typeof datos?.token_type !== 'string' || datos.token_type.toLowerCase() !== 'bearer' || !tokenValido(datos?.access_token)) {
    throw new Error('Google STS no devolvió una credencial de delegación válida.');
  }
  const tokenCompute = await delegar(fetchImpl, datos.access_token, alcanceCompute, reloj());
  const tokenSecretos = await delegar(fetchImpl, datos.access_token, alcanceGoogle, reloj());
  const informe = {proyecto, zona};
  informe.vm = await recurso(fetchImpl, 'vm', 'corte', `${compute}/instances/corte?fields=name,status`, tokenCompute);
  informe.disco = await recurso(fetchImpl, 'disco', 'corte-data', `${compute}/disks/corte-data?fields=name,status,sizeGb`, tokenCompute);
  for (const nombre of ['corte-session-secret', 'corte-encryption-key']) {
    informe[nombre] = await recurso(fetchImpl, 'secreto', nombre, `${secretos}/${nombre}?fields=name,createTime`, tokenSecretos);
  }
  informar(`Inventario CUTGC Google ${JSON.stringify(informe)}`);
  return informe;
}
