// Transporte HTTP de los contratos existentes. Flask sigue siendo el dueño de las sesiones y las mutaciones.
import { timingSafeEqual } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream/promises';

const entrada = new Set([
  'accept', 'accept-language', 'content-type', 'content-length', 'origin', 'range', 'if-range',
  'if-none-match', 'if-modified-since', 'last-event-id', 'authorization',
  'x-ch-hub', 'x-corte-cache-scope', 'x-corte-expected-creator',
]);
const salida = new Set([
  'content-type', 'content-length', 'content-disposition', 'content-encoding', 'content-range',
  'accept-ranges', 'etag', 'last-modified', 'location', 'set-cookie', 'retry-after', 'allow',
  'www-authenticate', 'content-security-policy', 'x-accel-buffering', 'vary',
]);
const permitidos = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']);
const lecturasEnsayo = new Set(['/api/health', '/api/cloud/config', '/api/cloud/session']);
const lecturasFrio = new Set(['/api/health', '/api/cloud/session']);
const salidaFrio = new Set(['content-type','content-length','content-encoding']);
const escriturasEnsayo = new Set(['/api/cloud/login', '/api/cloud/logout']);

function privado(res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}
function responder(res, status, codigo, mensaje) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({error: {codigo, mensaje}}));
}
function credencialValida(actual, esperado) {
  if (!actual || !esperado) return false;
  const a = Buffer.from(actual), b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function crearGateway({ obtenerSesion, transporteFrio, env = process.env, conectar = httpsRequest }) {
  return async function gateway(req, res) {
    privado(res);
    const path = req.url ?? '';
    const ruta = path.split('?')[0];
    if (!/^\/(api|img|oauth)(?:\/|$)/.test(ruta) || /^\/api\/cutgc\/?$/i.test(ruta) ||
        /[\\\r\n#]/.test(path) || !permitidos.has(req.method)) {
      return responder(res, 404, 'no_encontrado', 'No encontramos esa ruta.');
    }
    const frio = env.CUTGC_ENSAYO_FRIO === '1';
    let canonical;
    try { canonical = new URL(env.CUTGC_WEB_ORIGIN); } catch {}
    if (env.VERCEL_ENV !== 'production' || !canonical || canonical.protocol !== 'https:' ||
        canonical.origin !== env.CUTGC_WEB_ORIGIN || (!frio &&
        (!env.CORTE_VERCEL_RUNTIME_SECRET || env.CORTE_VERCEL_RUNTIME_SECRET.length < 32))) {
      return responder(res, 503, 'servicio_no_configurado', 'Este despliegue todavía no tiene configurado el estudio.');
    }
    if (req.headers.host?.toLowerCase() !== canonical.host) {
      return responder(res, 421, 'origen_invalido', 'Abre CUTGC desde el dominio de tu estudio.');
    }
    if (frio && (req.method !== 'GET' || !lecturasFrio.has(path) || req.headers['transfer-encoding'] ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0'))) {
      return responder(res, 404, 'no_encontrado', 'No encontramos esa ruta.');
    }
    if (env.CUTGC_ENSAYO_ACCESO === '1' &&
        !((req.method === 'GET' || req.method === 'HEAD') && lecturasEnsayo.has(ruta) ||
          req.method === 'POST' && escriturasEnsayo.has(ruta))) {
      return responder(res, 404, 'no_encontrado', 'No encontramos esa ruta.');
    }
    const consultaTransporte = ruta === '/api/vercel/transport';
    if (consultaTransporte && (req.method !== 'GET' ||
        !credencialValida(req.headers['x-corte-runtime-secret'], env.CORTE_VERCEL_RUNTIME_SECRET))) {
      return responder(res, 403, 'acceso_denegado', 'El transporte requiere autorización.');
    }
    const cron = ruta === '/api/vercel/keepalive';
    if (cron && (req.method !== 'GET' || !env.CRON_SECRET ||
        !credencialValida(req.headers.authorization, 'Bearer ' + env.CRON_SECRET))) {
      return responder(res, 401, 'sesion_requerida', 'La tarea requiere autorización.');
    }

    let destino;
    let secreto = env.CORTE_VERCEL_RUNTIME_SECRET;
    try {
      const session = await obtenerSesion({env});
      destino = new URL(session.domain(8000));
      if (destino.protocol !== 'https:' || destino.pathname !== '/' || destino.search ||
          destino.hash || destino.username || destino.password) throw Error('Origen');
      if (frio) secreto = transporteFrio(session);
    } catch {
      return responder(res, 503, 'conexion_no_disponible', 'El servicio de CUTGC no está disponible. Vuelve a intentarlo.');
    }
    if (res.destroyed) return;
    if (consultaTransporte) {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify({origin: destino.origin}));
      return;
    }
    const headers = { 'accept-encoding': 'identity', 'x-corte-runtime-secret': secreto };
    if (!cron && !frio) {
      for (const k of entrada) if (req.headers[k] !== undefined) headers[k] = req.headers[k];
      const cookies = (req.headers.cookie ?? '').split(';').map(c => c.trim())
        .filter(c => /^(?:__session|corte_session)=/.test(c));
      if (cookies.length) headers.cookie = cookies.join('; ');
      const ip = req.headers['x-vercel-forwarded-for'];
      if (env.VERCEL === '1' && typeof ip === 'string' && isIP(ip)) headers['x-corte-client-ip'] = ip;
    }
    let upstream;
    const cancelar = () => upstream?.destroy();
    try {
      const respuesta = await new Promise((resolve, reject) => {
        upstream = conectar(destino, { method: req.method, path: cron ? '/api/health' : path, headers }, resolve);
        upstream.once('error', reject);
        upstream.setTimeout(100_000, () => upstream.destroy(Error('Tiempo agotado')));
        req.once('aborted', cancelar);
        req.once('error', cancelar);
        res.once('close', cancelar);
        if (cron || frio) upstream.end();
        else req.pipe(upstream);
      });
      for (const [key, value] of Object.entries(respuesta.headers)) {
        if (value !== undefined && (frio ? salidaFrio : salida).has(key)) res.setHeader(key, value);
      }
      res.statusCode = respuesta.statusCode;
      res.flushHeaders();
      await pipeline(respuesta, res);
    } catch {
      if (!res.headersSent && !res.destroyed) {
        responder(res, 502, 'conexion_interrumpida', 'Se interrumpió la conexión con CUTGC. Consulta el estado antes de repetir la operación.');
      } else if (!res.destroyed) res.destroy();
    } finally {
      req.off('aborted', cancelar);
      req.off('error', cancelar);
      res.off('close', cancelar);
    }
  };
}
