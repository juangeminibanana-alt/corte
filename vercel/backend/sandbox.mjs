/** Lifecycle of the one Linux writer for CUTGC. All application data stays on its existing Drive. */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { crearRenovacion, perfilExplicito, entornoRuntime, esDriveProduccion, esDriveEnsayo, exigirConfiguracion, motivoConfiguracion, registrarEtapa, validarSecretoRuntime } from './wif.mjs';

const MOUNT = '/mnt/corte';
const HOME_RUNTIME = '/vercel/sandbox/corte-runtime';
const PORT = 8000;
const DRAIN_MS = 90_000;
const START = 'import json,os,sys; env=json.load(sys.stdin); os.environ.update(env); os.execl("./start.sh","./start.sh")';
const APP_ENV = [
  'CORTE_SESSION_SECRET', 'CORTE_ENCRYPTION_KEY', 'CORTE_VERCEL_RUNTIME_SECRET',
  'CORTE_FIREBASE_SERVICE_ACCOUNT_JSON', 'CORTE_FIREBASE_PROJECT_ID', 'CORTE_FIREBASE_WEB_CONFIG',
  'CORTE_CREATOR_INTEGRATIONS_JSON', 'CORTE_OWNER_UID', 'CORTE_OWNER_EMAIL', 'CORTE_MULTI_CREATOR', 'CORTE_CHAT_CODEX_DEVICE',
  'CORTE_IA_VERTEX_PROJECT', 'CORTE_VERTEX_SERVICE_ACCOUNT_JSON', 'GOOGLE_CLOUD_PROJECT', 'CORTE_TIKTOK_DISCOVERY_ACCESS_TOKEN',
  'CORTE_TIKTOK_DISCOVERY_ADVERTISER_ID', 'CORTE_TIKTOK_DISCOVERY_APP_ID', 'CORTE_TIKTOK_DISCOVERY_APP_SECRET',
];

function required(env, key, pattern, razon) {
  exigirConfiguracion(typeof env[key] === 'string' && pattern.test(env[key]), razon);
  return env[key];
}

function config(env) {
  env = entornoRuntime(env);
  const qa = env.CUTGC_ENSAYO_ACCESO === '1';
  const frio = env.CUTGC_ENSAYO_FRIO === '1';
  const productionWif = env.CUTGC_WIF_PRODUCCION === '1';
  exigirConfiguracion(env.VERCEL_ENV === 'production', 'entorno');
  const origin = required(env, 'CUTGC_WEB_ORIGIN', /^https:\/\/(?:[a-z0-9-]+\.)+[a-z0-9-]+$/, 'origen');
  const name = required(env, 'CUTGC_SANDBOX_NAME', /^[a-z0-9][a-z0-9-]{0,62}$/, 'sandbox');
  const drive = required(env, 'CUTGC_DRIVE_NAME', /^[a-z0-9][a-z0-9-]{0,62}$/, 'drive');
  const source = required(env, 'CUTGC_SANDBOX_SNAPSHOT', /^snap_[a-zA-Z0-9_-]+$/, 'snapshot');
  if (!frio) {
    required(env, 'CORTE_SESSION_SECRET', /^[^\r\n]{32,}$/, 'clave_sesion');
    required(env, 'CORTE_ENCRYPTION_KEY', /^[^\r\n]{32,}$/, 'clave_cifrado');
    validarSecretoRuntime(env.CORTE_VERCEL_RUNTIME_SECRET);
  }
  const adc = env.GOOGLE_APPLICATION_CREDENTIALS;
  exigirConfiguracion(!adc || (typeof adc === 'string' && adc.startsWith(MOUNT + '/') &&
    posix.normalize(adc) === adc && !/[\x00-\x1f\x7f]/u.test(adc)), 'adc');
  exigirConfiguracion(env.CORTE_FIREBASE_WEB_CONFIG, 'web_firebase');
  exigirConfiguracion(qa || productionWif || env.CORTE_FIREBASE_SERVICE_ACCOUNT_JSON || adc, 'credencial_firebase');
  exigirConfiguracion(env.CORTE_OWNER_UID || env.CORTE_OWNER_EMAIL, 'titular');
  exigirConfiguracion(env.CORTE_MULTI_CREATOR !== '1' || env.CORTE_OWNER_UID, 'titular_multi');
  const sessionMinutes = Number(env.CUTGC_SANDBOX_MINUTES || '45');
  exigirConfiguracion(Number.isInteger(sessionMinutes) && sessionMinutes >= 5 &&
    sessionMinutes <= (qa ? 45 : 1440), 'duracion');
  const dataMode = env.CORTE_VERCEL_DATA_MODE || 'existing';
  exigirConfiguracion(['existing', 'new'].includes(dataMode), 'modo_datos');
  const app = Object.fromEntries(APP_ENV.filter(key => env[key]).map(key => [key, env[key]]));
  if (adc) app.GOOGLE_APPLICATION_CREDENTIALS = adc;
  Object.assign(app, {
    CORTE_PUBLIC_URL: origin, CORTE_AUTH_PROVIDER: 'firebase', CORTE_DATA_DIR: MOUNT, PORT: String(PORT),
    CORTE_VERCEL_DATA_MODE: dataMode,
  });
  if (qa) Object.assign(app, {CUTGC_ENSAYO_ACCESO:'1', CUTGC_RUNTIME_GOOGLE_WIF:'1', CUTGC_WEB_ORIGIN:origin});
  if (frio) app.CUTGC_ENSAYO_FRIO = '1';
  if (productionWif) Object.assign(app, {
    CUTGC_WIF_PRODUCCION:'1', CUTGC_RUNTIME_GOOGLE_WIF:'1', CUTGC_WEB_ORIGIN:origin,
    CUTGC_SANDBOX_NAME:name, CUTGC_DRIVE_NAME:drive, GOOGLE_CLOUD_PROJECT:env.CORTE_FIREBASE_PROJECT_ID,
  });
  return { name, drive, source, origin, app, productionWif, delegar:productionWif || (qa && !frio),
    persistent:!qa, qa,
    frio, timeout:sessionMinutes * 60_000 };
}

// getOrCreate() in SDK 4.1.0 deletes/recreates a stale sandbox if the restore snapshot expired.
// The live request path never deletes a sandbox, creates a Drive or replaces saved configuration.
async function resolveSandbox(sdk, cfg, drive, marcar, wait) {
  marcar('sandbox_consultar');
  try {
    return await sdk.Sandbox.get({name: cfg.name, resume: false});
  } catch (error) {
    if (error.response?.status !== 404) throw error;
  }
  marcar('sandbox_crear');
  try {
    return await sdk.Sandbox.create({
      name: cfg.name, source: {type:'snapshot', snapshotId: cfg.source}, ports:[PORT],
      region: drive.region, mounts: {[MOUNT]: drive}, persistent: cfg.persistent,
      tags: {cutgc: 'backend', release: cfg.source, host: new URL(cfg.origin).hostname,
        ...(cfg.productionWif && {identidad:'wif-runtime'})},
      timeout: cfg.timeout, ...(cfg.persistent && {keepLastSnapshots:{count:1}}),
    });
  } catch (error) {
    if (error.response?.status !== 409) throw error;
  }
  marcar('sandbox_consultar_tras_conflicto');
  // Otra Function ya reservó el nombre. El índice de lectura puede tardar en mostrar la nueva VM.
  for (const delay of [250, 500, 1000, 2000, 4000]) {
    try {
      return await sdk.Sandbox.get({name:cfg.name, resume:false});
    } catch (error) {
      if (error.response?.status !== 404) throw error;
    }
    await wait(delay);
  }
  return await sdk.Sandbox.get({name:cfg.name, resume:false});
}

function verifySandbox(sandbox, cfg, drive) {
  const mounts = sandbox.mounts ?? {};
  const actual = mounts[MOUNT];
  if (sandbox.name !== cfg.name || sandbox.persistent !== cfg.persistent || sandbox.region !== drive.region ||
      sandbox.tags?.cutgc !== 'backend' || sandbox.tags?.release !== cfg.source ||
      sandbox.tags?.host !== new URL(cfg.origin).hostname || Object.keys(mounts).length !== 1 ||
      actual?.drive !== drive.name || actual.mode !== 'read-write') {
    throw new Error('El sandbox registrado no coincide con la versión, el dominio y el volumen configurados.');
  }
  if (cfg.productionWif ? sandbox.tags.identidad !== 'wif-runtime' || sandbox.tags.ensayo_frio :
      sandbox.tags.identidad === 'wif-runtime') throw Error('La identidad del runtime no corresponde a este perfil.');
  if (cfg.frio && (sandbox.tags.ensayo_frio !== '1' || sandbox.networkPolicy !== 'deny-all')) {
    throw new Error('La VM no pertenece al ensayo aislado.');
  }
}

function verifySession(session, region) {
  if (session.region !== region || session.routes?.length !== 1 || session.routes[0].port !== PORT) {
    throw new Error('La sesión no expone únicamente el puerto previsto del backend.');
  }
  const uri = new URL(session.domain(PORT));
  if (uri.protocol !== 'https:' || uri.port || uri.username || uri.password || uri.origin + '/' !== uri.href ||
      !/^[a-z\d-]+\.vercel\.run$/.test(uri.hostname)) throw new Error('Destino de sesión inesperado.');
  return uri.origin;
}

async function healthy(url, secret, fetcher, registrarHttp) {
  registrarHttp(undefined);
  let result;
  try {
    result = await fetcher(url + '/api/health', { headers: {'X-Corte-Runtime-Secret': secret},
      cache:'no-store', redirect:'error', signal:AbortSignal.timeout(2500) });
  } catch {
    return false;
  }
  registrarHttp(result.status);
  if (!result.ok) {
    await result.body?.cancel();
    if (result.status === 401 || result.status === 403) throw new Error('El backend rechazó la identidad del gateway.');
    return false;
  }
  const state = await result.json().catch(() => null);
  return state?.ok === true && state.cloud === true;
}

async function resumeAfterDrain(api, cfg, drive, previousId, wait, marcar) {
  for (let i = 0; i < 8; i++) {
    try {
      marcar('sandbox_reanudar');
      const active = await api.Sandbox.get({name:cfg.name, resume:true});
      marcar('sandbox_validar_montaje');
      verifySandbox(active, cfg, drive);
      marcar('sesion_validar');
      const session = active.currentSession();
      if (session.status === 'running' && session.sessionId && session.sessionId !== previousId) return active;
    } catch (error) {
      if (!['sandbox_stopping', 'sandbox_snapshotting'].includes(error.json?.error?.code)) throw error;
    }
    await wait(500);
  }
  throw new Error('La sesión anterior sigue cerrándose. Vuelve a consultar el estado.');
}

async function start(session, cfg) {
  // stdin is never part of a command line, HTTP query, sandbox tag or persistent environment.
  const child = await session.runCommand({cmd:'python3.13', cwd:HOME_RUNTIME,
    args:['-c', START], stdin:true, detached:true});
  try {
    await child.writeStdin(Buffer.from(JSON.stringify(cfg.app)));
  } finally {
    await child.closeStdin();
  }
}

// Usa el artefacto CommonJS autocontenido que el build prueba con require(ESM) deshabilitado.
const requireLocal = createRequire(import.meta.url);
class InterfazSdkInvalida extends Error {}
export function cargarSdkRuntime() {
  const sdk = requireLocal('./sandbox-sdk.cjs');
  if (typeof sdk?.Drive?.get !== 'function' || typeof sdk?.Sandbox?.get !== 'function' ||
      typeof sdk?.Sandbox?.create !== 'function') throw new InterfazSdkInvalida();
  return sdk;
}

const CODIGOS_CARGA = new Set(['MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','ERR_REQUIRE_ESM','ERR_REQUIRE_ASYNC_MODULE',
  'ERR_DLOPEN_FAILED','ERR_PACKAGE_PATH_NOT_EXPORTED','ERR_PACKAGE_IMPORT_NOT_DEFINED','ERR_UNSUPPORTED_DIR_IMPORT']);
const MODULOS_CARGA = new Map([
  ['@workflow/serde','workflow_serde'], ['@vercel/drives','vercel_drives'], ['@vercel/sandbox','vercel_sandbox'],
  ['@vercel/oidc','vercel_oidc'], ['undici','undici'], ['jose','jose'],
]);
function falloCarga(error) {
  if (error instanceof InterfazSdkInvalida) return {fase:'cargar_sdk', razon:'exportaciones'};
  const evento = {fase:'cargar_sdk', razon:CODIGOS_CARGA.has(error?.code) ? error.code : 'no_clasificado'};
  if (typeof error?.message !== 'string') return evento;
  // De un error conocido de Node sólo se clasifica el primer módulo. Rutas, stacks y mensajes son privados.
  const destino = /^(?:Cannot find (?:module|package) ['"]([^'"\r\n]+)['"]|require\(\) of ES Module ([^\s]+) from )/.exec(error.message);
  const ruta = (destino?.[1] ?? destino?.[2] ?? '').replaceAll('\\','/');
  const modulo = ruta.split('/node_modules/').at(-1);
  if (ruta === './sandbox-sdk.cjs' || ruta.endsWith('/sandbox-sdk.cjs')) evento.modulo = 'bundle';
  else {
    const nombre = /^(@[^/]+\/[^/]+|[^/]+)(?:\/|$)/.exec(modulo)?.[1];
    if (MODULOS_CARGA.has(nombre)) evento.modulo = MODULOS_CARGA.get(nombre);
  }
  return evento;
}

// Sólo las sesiones ya comprobadas y con Flask sano proporcionan una credencial al gateway.
const transportesFrios = new WeakMap();
export function transporteFrioDe(session) {
  const valor = transportesFrios.get(session);
  if (!valor) throw Error('La sesión de ensayo aún no confirmó su transporte.');
  return valor;
}
const identificadorSesion = id => createHash('sha256').update(id).digest('hex').slice(0,16);

// Un Drive que ya reporta titular nunca provoca un alta. Espera únicamente a que ese nombre sea visible.
async function leerSandboxAsignado(control, name, wait) {
  for (const ms of [250,500,1000,2000,4000]) {
    try {
      return await control.Sandbox.get({name, resume:false});
    } catch (error) {
      if (error.response?.status !== 404) throw error;
    }
    await wait(ms);
  }
  return control.Sandbox.get({name, resume:false});
}

// Observa las llamadas del SDK sin alterar el algoritmo de resolución ni sus reintentos por nombre.
function sandboxFrio(api, informar) {
  let huboConflicto = false;
  async function observar(operacion, fn) {
    try {
      const valor = await fn();
      const evento = {fase:'control_frio', operacion, resultado:'ok'};
      if (operacion === 'reanudar') evento.sesion = identificadorSesion(valor.currentSession().sessionId);
      informar(evento);
      return valor;
    } catch (error) {
      const evento = {fase:'control_frio', operacion, resultado:'error'};
      const status = error?.response?.status;
      if (Number.isInteger(status) && status >= 400 && status <= 599) evento.http = status;
      if (operacion === 'crear' && status === 409) huboConflicto = true;
      informar(evento);
      throw error;
    }
  }
  return {Sandbox:{
    get: opciones => observar(opciones.resume ? 'reanudar' : huboConflicto ? 'relectura' : 'lectura_inicial',
      () => api.Sandbox.get(opciones)),
    create: opciones => observar('crear', () => api.Sandbox.create({...opciones, networkPolicy:'deny-all',
      tags:{...opciones.tags,ensayo_frio:'1'}})),
  }};
}

/** Single flight for concurrent requests within a function. Drive mount and start.sh's flock cover other instances. */
export function crearSupervisor({env = process.env, sdk, cargarSdk = cargarSdkRuntime, fetcher = fetch, wait = sleep, now = Date.now,
  informar = registrarEtapa, renovar = crearRenovacion({now,informar}),
  prepararOverlay = async session => (await import('./overlay-frio.mjs')).prepararOverlayFrio(session),
  obtenerClavesFrio = async session => (await import('./frio.mjs')).clavesFrio(session)} = {}) {
  let pending;
  let recent;
  let etapa;
  let operacion;
  let httpSalud;
  const marcar = valor => { operacion = valor; };
  const registrarHttp = valor => { httpSalud = valor; };
  async function prepare() {
    etapa = 'configuracion';
    const cfg = config(env);
    etapa = 'cargar_sdk';
    const api = sdk || await cargarSdk();
    if (typeof api?.Drive?.get !== 'function' || typeof api?.Sandbox?.get !== 'function') {
      throw new InterfazSdkInvalida();
    }
    etapa = 'montar';
    marcar('drive_consultar');
    const drive = await api.Drive.get({name:cfg.drive});
    marcar('drive_validar');
    if (drive.name !== cfg.drive || !drive.region) throw new Error('El volumen configurado no está disponible.');
    if (cfg.productionWif && !esDriveProduccion(drive)) throw Error('El Drive no coincide con producción.');
    if (cfg.qa && !esDriveEnsayo(drive)) throw Error('El Drive no coincide con el ensayo.');
    const control = cfg.frio ? sandboxFrio(api, informar) : api;
    const asignado = drive.currentSandboxName || drive.currentSessionId;
    let sesionAsignada;
    let stored;
    if (asignado) {
      marcar('drive_validar_titular');
      if (drive.currentSandboxName && drive.currentSandboxName !== cfg.name) throw Error('El volumen ya tiene otro titular.');
      marcar('sandbox_leer_asignado');
      stored = await leerSandboxAsignado(control, cfg.name, wait);
    } else {
      stored = await resolveSandbox(control, cfg, drive, marcar, wait);
    }
    marcar('sandbox_validar_montaje');
    verifySandbox(stored, cfg, drive);
    if (asignado) {
      marcar('drive_validar_sesion');
      const titular = stored.currentSession();
      if (!titular?.sessionId || titular.status !== 'running' ||
          (drive.currentSessionId && titular.sessionId !== drive.currentSessionId)) throw Error('El titular del volumen no coincide.');
      sesionAsignada = titular.sessionId;
    }
    // Resume by name only after checking stored metadata. Bind all work to this particular VM session.
    marcar('sandbox_reanudar');
    let active = await control.Sandbox.get({name:cfg.name, resume:true});
    marcar('sandbox_validar_montaje');
    verifySandbox(active, cfg, drive);
    marcar('sesion_validar');
    let session = active.currentSession();
    if (sesionAsignada && (session.status !== 'running' || session.sessionId !== sesionAsignada)) {
      throw Error('Cambió el titular del volumen mientras se comprobaba la sesión.');
    }
    let url = verifySession(session, drive.region);
    let expires = active.expiresAt?.getTime();
    if (!Number.isFinite(expires) || !session.sessionId) throw new Error('No se pudo comprobar la duración de la sesión.');
    if (cfg.frio && expires - now() <= DRAIN_MS) {
      // El ensayo observa el arranque, nunca provoca otro parando una VM al final de su sesión.
      throw Error('La sesión de ensayo está cerca de caducar.');
    }
    if (expires - now() <= DRAIN_MS) {
      // drain.sh marks this VM as draining and releases its Drive lock. Never stop its replacement by name.
      try {
        marcar('sesion_drenar');
        const drain = await session.runCommand({cmd:'./drain.sh', cwd:HOME_RUNTIME, args:[]});
        if (drain.exitCode !== 0) throw new Error('La sesión sigue cerrando operaciones pendientes.');
        marcar('sesion_detener');
        await session.stop();
      } catch (error) {
        if (error.response?.status !== 410 && !['sandbox_stopping','sandbox_snapshotting'].includes(error.json?.error?.code)) throw error;
      }
      active = await resumeAfterDrain(control, cfg, drive, session.sessionId, wait, marcar);
      marcar('sesion_validar');
      session = active.currentSession();
      url = verifySession(session, drive.region);
      expires = active.expiresAt?.getTime();
      if (!Number.isFinite(expires) || expires - now() <= DRAIN_MS) throw new Error('La sesión nueva no ofrece suficiente tiempo.');
    }
    if (cfg.frio) {
      marcar('sesion_frio_validar');
      if (session.status !== 'running' || session.sourceSnapshotId !== cfg.source || session.networkPolicy !== 'deny-all' ||
          (drive.currentSessionId && session.sessionId !== drive.currentSessionId)) throw Error('Sesión de ensayo no verificable.');
      marcar('overlay_frio');
      await prepararOverlay(session);
      marcar('claves_efimeras');
      const claves = await obtenerClavesFrio(session);
      for (const key of ['CORTE_VERCEL_RUNTIME_SECRET','CORTE_SESSION_SECRET','CORTE_ENCRYPTION_KEY']) {
        validarSecretoRuntime(claves[key]);
        cfg.app[key] = claves[key];
      }
    } else if (cfg.delegar) {
      if (session.status !== 'running') throw Error('La sesión no está activa.');
      if (cfg.productionWif && (!session.sourceSnapshotId ||
          (session.sourceSnapshotId !== cfg.source && session.sourceSnapshotId !== active.currentSnapshotId))) {
        throw Error('La sesión no procede de la versión configurada ni de su continuidad persistente.');
      }
      etapa = 'credencial'; // crearRenovacion identifica el paso preciso del canje.
      await renovar(session);
    }
    etapa = 'salud';
    marcar('salud_consultar');
    const secret = cfg.app.CORTE_VERCEL_RUNTIME_SECRET;
    if (!await healthy(url, secret, fetcher, registrarHttp)) {
      marcar('runtime_arrancar');
      httpSalud = undefined;
      if (cfg.frio) informar({fase:'control_frio', operacion:'arrancar', sesion:identificadorSesion(session.sessionId)});
      await start(session, cfg);
      marcar('salud_esperar');
      let ready = false;
      for (let i = 0; i < 15; i++) {
        await wait(500);
        if (await healthy(url, secret, fetcher, registrarHttp)) { ready = true; break; }
      }
      if (!ready) throw new Error('El backend no pudo abrir el volumen o confirmar su estado.');
    }
    if (cfg.frio) transportesFrios.set(session,secret);
    recent = { session, until: Math.min(now() + 5_000, expires - DRAIN_MS) };
    return session;
  }
  return async function obtener() {
    if (recent && now() < recent.until) return recent.session;
    pending ??= prepare().catch(error => {
      if (perfilExplicito(env) && etapa !== 'credencial') {
        if (etapa === 'configuracion') informar({fase:etapa, razon:motivoConfiguracion(error)});
        else if (etapa === 'cargar_sdk') informar(falloCarga(error));
        else {
          const status = error?.response?.status ?? (etapa === 'salud' ? httpSalud : undefined);
          const evento = {fase:etapa, operacion};
          if (Number.isInteger(status) && status >= 400 && status < 600) evento.http = status;
          informar(evento);
        }
      }
      throw error;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

const obtener = crearSupervisor();
export function obtenerSesionCorte() { return obtener(); }
