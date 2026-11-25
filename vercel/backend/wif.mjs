// Sólo la Function usa la identidad de Vercel y el token federado de Google.
import {coincideRecurso} from './recursos-fijados.mjs';
import {Readable} from 'node:stream';
import {getVercelOidcTokenSync, verifyVercelOidcToken} from '@vercel/oidc';

const TEAM = 'juangeminibanana-5511';
const GOOGLE_PROJECT = 'e-book-21589';
const QA_BOX = 'cutgc-qa-wif';
const QA_BOX_FRIO = 'cutgc-qa-frio-20261125';
const PRODUCTION_NAME = 'cutgc-estudio';
const PRODUCTION_HOST = 'cutgc-estudio.vercel.app';
const QA_DRIVE = 'cutgc-qa-posix-20261125';
const HOST = /^cutgc-estudio-[a-z0-9]{9}-juangeminibanana-5511\.vercel\.app$/;
const ACCOUNT = 'cutgc-vercel-runtime@e-book-21589.iam.gserviceaccount.com';
const PROVIDER = '//iam.googleapis.com/projects/1026985150312/locations/global/workloadIdentityPools/cutgc-vercel-lectura/providers/cutgc-produccion';
const STS = 'https://sts.googleapis.com/v1/token';
const IAM = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' + ACCOUNT + ':generateAccessToken';
const CLOUD = 'https://www.googleapis.com/auth/cloud-platform';
const EMAIL = 'https://www.googleapis.com/auth/userinfo.email';
const VERIFY = {issuer:'https://oidc.vercel.com/' + TEAM, audience:'https://vercel.com/' + TEAM,
  subject:'owner:' + TEAM + ':project:cutgc-estudio:environment:production', environment:'production',
  algorithms:['RS256'], requiredClaims:['exp','iat','sub','aud','iss']};
const MAX_RESPONSE = 32 * 1024;
const REFRESH_MS = 5 * 60_000;
const REASONS = new Set(['invalid_target','invalid_grant','invalid_request','unauthorized_client','access_denied',
  'PERMISSION_DENIED','UNAUTHENTICATED','NOT_FOUND','FAILED_PRECONDITION','RESOURCE_EXHAUSTED','UNAVAILABLE',
  'SERVICE_DISABLED','IAM_PERMISSION_DENIED','ACCESS_TOKEN_SCOPE_INSUFFICIENT','SERVICE_ACCOUNT_DISABLED']);
export const registrarEtapa = event => console.info(
  (process.env.CUTGC_WIF_PRODUCCION === '1' ? 'CUTGC_WIF_PRODUCCION ' : 'CUTGC_WIF_QA ') + JSON.stringify(event));

// La lista impide registrar el mensaje o una propiedad arbitraria de una excepción.
const MOTIVOS_CONFIG = new Set([
  'flags', 'plataforma', 'entorno', 'proyecto', 'despliegue', 'origen', 'origen_alias',
  'sandbox', 'drive', 'snapshot', 'proyecto_firebase', 'proyecto_vertex', 'web_firebase',
  'clave_sesion', 'clave_cifrado', 'clave_runtime', 'adc', 'credencial_firebase',
  'titular', 'titular_multi', 'duracion', 'modo_datos',
]);
class ErrorConfiguracion extends Error {
  constructor(razon) {
    super('La configuración del runtime no es válida.');
    this.razon = razon;
  }
}
export function exigirConfiguracion(valido, razon) {
  if (!valido) throw new ErrorConfiguracion(razon);
}
export function motivoConfiguracion(error) {
  return error instanceof ErrorConfiguracion && MOTIVOS_CONFIG.has(error.razon) ? error.razon : 'interna';
}
export function validarSecretoRuntime(secret) {
  exigirConfiguracion(typeof secret === 'string' && /^[\x20-\x7e]{32,256}$/.test(secret) &&
    secret.trim() === secret, 'clave_runtime');
}

export function esDriveProduccion(drive) {
  return drive?.name === PRODUCTION_NAME && coincideRecurso(drive.driveId, 'driveProduccion') &&
    drive.region === 'iad1' && coincideRecurso(drive.projectId, 'proyecto');
}

export function esDriveEnsayo(drive) {
  return drive?.region === 'iad1' && coincideRecurso(drive.driveId, 'driveEnsayo') &&
    coincideRecurso(drive.projectId, 'proyecto');
}

export function esSnapshotProduccion(id) {
  // Las dos imágenes históricas fueron construidas antes de incorporar el perfil delegado de producción.
  return typeof id === 'string' && /^snap_[a-zA-Z0-9_-]+$/.test(id) &&
    !coincideRecurso(id, 'snapshotAnterior') && !coincideRecurso(id, 'snapshotFrio');
}

export function perfilExplicito(env) {
  return [env.CUTGC_WIF_PRODUCCION, env.CUTGC_RUNTIME_GOOGLE_WIF, env.CUTGC_ENSAYO_ACCESO, env.CUTGC_ENSAYO_FRIO]
    .some(v => v !== undefined && v !== '0');
}

function validarPlataforma(env) {
  exigirConfiguracion(env.VERCEL === '1', 'plataforma');
  exigirConfiguracion(env.VERCEL_ENV === 'production' &&
    (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV === 'production'), 'entorno');
  exigirConfiguracion(coincideRecurso(env.VERCEL_PROJECT_ID, 'proyecto'), 'proyecto');
  exigirConfiguracion(/^dpl_[a-zA-Z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID ?? ''), 'despliegue');
}

function validarWebFirebase(env) {
  let firebase;
  try { firebase = JSON.parse(env.CORTE_FIREBASE_WEB_CONFIG); } catch {}
  exigirConfiguracion(firebase?.projectId === GOOGLE_PROJECT, 'web_firebase');
}

export function entornoRuntime(env) {
  if ([undefined,'0'].includes(env.CUTGC_WIF_PRODUCCION)) return entornoEnsayo(env) ?? env;
  exigirConfiguracion(env.CUTGC_WIF_PRODUCCION === '1' && env.CUTGC_RUNTIME_GOOGLE_WIF === '1' &&
    [env.CUTGC_ENSAYO_ACCESO,env.CUTGC_ENSAYO_FRIO].every(v => v === undefined || v === '0'), 'flags');
  validarPlataforma(env);
  exigirConfiguracion(HOST.test(env.VERCEL_URL ?? '') &&
    (!env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_PROJECT_PRODUCTION_URL === PRODUCTION_HOST) &&
    env.CUTGC_WEB_ORIGIN === 'https://' + PRODUCTION_HOST, 'origen');
  exigirConfiguracion(!env.VERCEL_ORG_ID || coincideRecurso(env.VERCEL_ORG_ID, 'equipo'), 'proyecto');
  exigirConfiguracion(env.CUTGC_SANDBOX_NAME === PRODUCTION_NAME, 'sandbox');
  exigirConfiguracion(env.CUTGC_DRIVE_NAME === PRODUCTION_NAME, 'drive');
  exigirConfiguracion(esSnapshotProduccion(env.CUTGC_SANDBOX_SNAPSHOT), 'snapshot');
  exigirConfiguracion((env.CORTE_VERCEL_DATA_MODE ?? 'existing') === 'existing', 'modo_datos');
  exigirConfiguracion(env.CORTE_FIREBASE_PROJECT_ID === GOOGLE_PROJECT &&
    (!env.GOOGLE_CLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT === GOOGLE_PROJECT), 'proyecto_firebase');
  exigirConfiguracion(env.CORTE_IA_VERTEX_PROJECT === GOOGLE_PROJECT, 'proyecto_vertex');
  validarWebFirebase(env);
  exigirConfiguracion(!env.GOOGLE_APPLICATION_CREDENTIALS, 'adc');
  exigirConfiguracion(!env.CORTE_FIREBASE_SERVICE_ACCOUNT_JSON && !env.CORTE_VERTEX_SERVICE_ACCOUNT_JSON, 'credencial_firebase');
  return env;
}

export function entornoEnsayo(env) {
  if (!perfilExplicito(env)) return null;
  exigirConfiguracion([undefined,'0'].includes(env.CUTGC_WIF_PRODUCCION), 'flags');
  const frio = env.CUTGC_ENSAYO_FRIO === '1';
  const wif = env.CUTGC_RUNTIME_GOOGLE_WIF ?? '0';
  exigirConfiguracion([undefined,'0','1'].includes(env.CUTGC_ENSAYO_FRIO) &&
    env.CUTGC_ENSAYO_ACCESO === '1' && wif === (frio ? '0' : '1'), 'flags');
  validarPlataforma(env);
  const host = env.VERCEL_URL;
  exigirConfiguracion(typeof host === 'string', 'origen');
  exigirConfiguracion(host !== 'cutgc-estudio.vercel.app' && host !== 'cutgc-estudio-' + TEAM + '.vercel.app' &&
    !host.startsWith('cutgc-estudio-git-'), 'origen_alias');
  exigirConfiguracion(HOST.test(host), 'origen');
  exigirConfiguracion(env.CUTGC_SANDBOX_NAME === (frio ? QA_BOX_FRIO : QA_BOX), 'sandbox');
  exigirConfiguracion(env.CUTGC_DRIVE_NAME === QA_DRIVE, 'drive');
  exigirConfiguracion(env.CORTE_FIREBASE_PROJECT_ID === GOOGLE_PROJECT, 'proyecto_firebase');
  exigirConfiguracion(env.CORTE_IA_VERTEX_PROJECT === GOOGLE_PROJECT, 'proyecto_vertex');
  if (frio) {
    exigirConfiguracion(coincideRecurso(env.CUTGC_SANDBOX_SNAPSHOT, 'snapshotFrio'), 'snapshot');
    return {
      VERCEL:'1', VERCEL_ENV:'production', CUTGC_ENSAYO_ACCESO:'1', CUTGC_ENSAYO_FRIO:'1',
      CUTGC_RUNTIME_GOOGLE_WIF:'0', CUTGC_WEB_ORIGIN:'https://' + host,
      CUTGC_DRIVE_NAME:QA_DRIVE, CUTGC_SANDBOX_NAME:QA_BOX_FRIO, CUTGC_SANDBOX_SNAPSHOT:env.CUTGC_SANDBOX_SNAPSHOT,
      CUTGC_SANDBOX_MINUTES:env.CUTGC_SANDBOX_MINUTES, CORTE_VERCEL_DATA_MODE:'existing',
      CORTE_FIREBASE_PROJECT_ID:GOOGLE_PROJECT, CORTE_IA_VERTEX_PROJECT:GOOGLE_PROJECT,
      GOOGLE_CLOUD_PROJECT:GOOGLE_PROJECT, CORTE_OWNER_UID:'cutgc-ensayo-frio', CORTE_MULTI_CREATOR:'0',
      CORTE_FIREBASE_WEB_CONFIG:JSON.stringify({projectId:GOOGLE_PROJECT, authDomain:'ensayo.invalid',
        apiKey:'ensayo-sin-proveedor', appId:'ensayo-sin-proveedor'}),
    };
  }
  validarWebFirebase(env);
  validarSecretoRuntime(env.CUTGC_QA_RUNTIME_SECRET);
  // Lista explícita: una configuración que el proyecto herede de Production nunca aporta las claves de QA.
  return {VERCEL:'1', VERCEL_ENV:'production', CUTGC_ENSAYO_ACCESO:'1', CUTGC_RUNTIME_GOOGLE_WIF:'1',
    CUTGC_WEB_ORIGIN:'https://' + env.VERCEL_URL, CUTGC_DRIVE_NAME:QA_DRIVE, CUTGC_SANDBOX_NAME:QA_BOX,
    CUTGC_SANDBOX_SNAPSHOT:env.CUTGC_SANDBOX_SNAPSHOT, CUTGC_SANDBOX_MINUTES:env.CUTGC_SANDBOX_MINUTES,
    CORTE_VERCEL_DATA_MODE:'existing', CORTE_SESSION_SECRET:env.CUTGC_QA_SESSION_SECRET,
    CORTE_ENCRYPTION_KEY:env.CUTGC_QA_ENCRYPTION_KEY, CORTE_VERCEL_RUNTIME_SECRET:env.CUTGC_QA_RUNTIME_SECRET,
    CORTE_FIREBASE_WEB_CONFIG:env.CORTE_FIREBASE_WEB_CONFIG, CORTE_FIREBASE_PROJECT_ID:GOOGLE_PROJECT,
    GOOGLE_CLOUD_PROJECT:GOOGLE_PROJECT, CORTE_IA_VERTEX_PROJECT:GOOGLE_PROJECT,
    CORTE_OWNER_UID:env.CORTE_OWNER_UID, CORTE_OWNER_EMAIL:env.CORTE_OWNER_EMAIL, CORTE_MULTI_CREATOR:env.CORTE_MULTI_CREATOR};
}

function opaque(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 16_384 && /^[!-~]+$/.test(value);
}

async function readJson(response) {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json') || !response.body) {
    await response.body?.cancel();
    throw Error('Google no confirmó la delegación temporal.');
  }
  const reader = response.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) throw Error('Respuesta excesiva.');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

class GoogleStatus extends Error {
  constructor(http, reason) { super('Google rechazó la delegación temporal.'); this.http = http; this.reason = reason; }
}
async function google(fetcher, url, data, bearer) {
  const headers = {'content-type':'application/json', accept:'application/json'};
  if (bearer) headers.authorization = 'Bearer ' + bearer;
  const response = await fetcher(url, {method:'POST', headers, body:JSON.stringify(data),
    redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10_000)});
  if (response.ok) return readJson(response);
  const failure = (await readJson(response).catch(() => null))?.error;
  const detail = Array.isArray(failure?.details) && failure.details.find(d =>
    d?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo' && REASONS.has(d.reason));
  const reason = detail?.reason ?? failure?.status ?? failure;
  throw new GoogleStatus(response.status, REASONS.has(reason) ? reason : undefined);
}

async function delegate({readOidc, verify, fetcher, now, phase}) {
  // El SDK obtiene el JWT del contexto interno de la plataforma o de VERCEL_OIDC_TOKEN.
  // La firma y todos los identificadores se validan antes del canje. Ninguna ruta recibe un JWT en su petición.
  const oidc = await readOidc();
  if (!opaque(oidc) || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(oidc)) throw Error('Identidad de plataforma ausente.');
  phase('firma_claims');
  // Extraer los dos identificadores sólo permite seleccionar las huellas ya fijadas.
  // El SDK comprueba ambos claims y la firma antes de entregar una credencial a Google.
  const claims = JSON.parse(Buffer.from(oidc.split('.')[1], 'base64url').toString('utf8'));
  if (!coincideRecurso(claims?.owner_id, 'equipo') || !coincideRecurso(claims?.project_id, 'proyecto')) {
    throw Error('La identidad está fuera del proyecto de producción.');
  }
  const {payload} = await verify(oidc, {...VERIFY, ownerId:claims.owner_id, projectId:claims.project_id});
  const current = Math.floor(now() / 1000);
  if (payload.aud !== VERIFY.audience || !Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.iat) ||
      payload.exp <= current + 30 || payload.iat > current + 30 || payload.exp <= payload.iat ||
      payload.exp - payload.iat > 2 * 3600 + 60) throw Error('Vigencia de identidad no válida.');
  phase('sts');
  const sts = await google(fetcher, STS, {audience:PROVIDER, grantType:'urn:ietf:params:oauth:grant-type:token-exchange',
    requestedTokenType:'urn:ietf:params:oauth:token-type:access_token', scope:CLOUD,
    subjectTokenType:'urn:ietf:params:oauth:token-type:jwt', subjectToken:oidc});
  if (sts?.token_type?.toLowerCase() !== 'bearer' || !opaque(sts.access_token)) throw Error('Respuesta de STS no válida.');
  phase('impersonacion');
  const sa = await google(fetcher, IAM, {scope:[CLOUD, EMAIL], lifetime:'600s'}, sts.access_token);
  const expiry = Date.parse(sa?.expireTime);
  if (!opaque(sa?.accessToken) || !Number.isFinite(expiry) || expiry <= now() + REFRESH_MS ||
      expiry > now() + 660_000) throw Error('Delegación de la cuenta del runtime no válida.');
  return {token:sa.accessToken, expiry:sa.expireTime, service_account:ACCOUNT};
}

export function crearRenovacion({fetcher = fetch, readOidc = getVercelOidcTokenSync,
  verify = verifyVercelOidcToken, now = Date.now, informar = registrarEtapa} = {}) {
  // Sólo recordamos la vigencia confirmada en esta sesión. Otra Function puede renovar simultáneamente.
  let lastSession;
  let deadline = 0;
  const enCurso = new Map();
  async function publicar(session) {
    let stage = 'oidc_disponible';
    try {
      const access = await delegate({readOidc, verify, fetcher, now, phase: value => { stage = value; }});
      stage = 'instalar';
      const result = await session.runCommand({cmd:'./.venv/bin/python', cwd:'/vercel/sandbox/corte-runtime',
        args:['-m','cloud.vercel_runtime.publicar_acceso'], stdin:Readable.from([Buffer.from(JSON.stringify(access))]),
        signal:AbortSignal.timeout(10_000)});
      if (result.exitCode !== 0) throw Error();
      const seconds = (await result.stdout()).trim();
      const installed = Number(seconds) * 1000;
      if (!/^\d{1,12}$/.test(seconds) || installed < Math.floor(Date.parse(access.expiry)/1000)*1000 ||
          installed > now() + 660_000) throw Error();
      lastSession = session.sessionId;
      deadline = installed;
      informar({fase:'delegacion_confirmada',caducidadUTC:new Date(installed).toISOString()});
    } catch (error) {
      const event = {fase:stage};
      if (error instanceof GoogleStatus) { event.http = error.http; if (error.reason) event.razon = error.reason; }
      informar(event);
      // Nunca propagar cuerpos OAuth, detalles JWT, argumentos del SDK o logs del proceso.
      throw Error('No se pudo confirmar la credencial temporal de la cuenta del runtime.');
    }
  }
  return async function renovar(session) {
    const id = session.sessionId;
    if (!id) throw Error('La sesión no está identificada.');
    if (id === lastSession && now() + REFRESH_MS < deadline) return;
    if (!enCurso.has(id)) enCurso.set(id, publicar(session).finally(() => enCurso.delete(id)));
    return enCurso.get(id);
  };
}
