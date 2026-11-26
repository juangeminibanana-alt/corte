// Routing Middleware. Vercel conserva el cuerpo original con skipMiddlewareRequestBody.
const rutasPost = new Set(['/api/publicaciones/shop/archivo', '/api/cloud/import',
  '/api/ia/codex/completar', '/api/ia/codex/importar']);
const rutaParte = /^\/api\/publicaciones\/shop\/archivo\/[a-f0-9]{40}\/partes\/[0-9]+$/;
const fotoComentario = /^\/api\/comunidad\/comentarios\/hilos\/[A-Za-z0-9._~-]{1,900}\/mensajes\/foto$/;
const cabecerasCarga = ['accept', 'accept-language', 'authorization', 'content-type', 'content-length',
  'origin', 'x-ch-hub', 'x-corte-cache-scope', 'x-corte-expected-creator'];
const cabecerasPrivadas = {'cache-control':'private, no-store', 'vercel-cdn-cache-control':'no-store',
  'referrer-policy':'no-referrer', 'x-content-type-options':'nosniff'};

function fallo(status, codigo, mensaje) {
  const headers = new Headers(cabecerasPrivadas);
  headers.set('content-type', 'application/json; charset=utf-8');
  if (status === 503) headers.set('retry-after', '10');
  return new Response(JSON.stringify({error:{codigo, mensaje}}), {status, headers});
}

function origenCanonico(valor) {
  if (typeof valor !== 'string' || valor.length > 261) return false;
  try {
    const url = new URL(valor);
    return url.origin === valor && url.protocol === 'https:' && !url.port &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(url.hostname) &&
      !/(?:^|\.)(?:tmp\.now|now\.sh|now\.app|vercel\.live)$/.test(url.hostname) &&
      !/-git-[^.]*\.vercel\.app$/.test(url.hostname);
  } catch { return false; }
}

function ipDeVercel(valor) {
  if (!valor) return null;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(valor)) {
    return valor.split('.').every(o => String(Number(o)) === o && Number(o) <= 255) ? valor : null;
  }
  if (!valor.includes(':') || !/^[0-9a-f:.]+$/i.test(valor)) return null;
  try { return new URL('http://[' + valor + ']/').hostname.slice(1,-1); } catch { return null; }
}

function cabecerasParaFlask(originales, secreto) {
  const headers = new Headers();
  for (const nombre of cabecerasCarga) {
    const valor = originales.get(nombre);
    if (valor !== null) headers.set(nombre, valor);
  }
  const cookies = (originales.get('cookie') || '').split(';').map(c => c.trim())
    .filter(c => /^(?:__session|corte_session)=/.test(c));
  if (cookies.length) headers.set('cookie', cookies.join('; '));
  const ip = ipDeVercel(originales.get('x-vercel-forwarded-for'));
  if (ip) headers.set('x-corte-client-ip', ip);
  headers.set('x-corte-runtime-secret', secreto);
  return headers;
}

// Protocolo de @vercel/edge rewrite({request:{headers}}). Las cabeceras se aplican a la solicitud de destino.
function reescribir(destino, solicitud) {
  const headers = new Headers(cabecerasPrivadas);
  headers.set('x-middleware-rewrite', destino.href);
  headers.set('x-middleware-override-headers', [...solicitud.keys()].join(','));
  for (const [nombre, valor] of solicitud) headers.set('x-middleware-request-' + nombre, valor);
  return new Response(null, {headers});
}

export async function dirigirCarga(request, env, consultar = fetch) {
  const url = new URL(request.url);
  if (!(request.method === 'POST' && (rutasPost.has(url.pathname) || fotoComentario.test(url.pathname)) ||
        request.method === 'PUT' && rutaParte.test(url.pathname))) {
    return fallo(404, 'no_encontrado', 'No encontramos esa ruta.');
  }
  const origen = env.CUTGC_WEB_ORIGIN;
  const secreto = env.CORTE_VERCEL_RUNTIME_SECRET;
  if (env.VERCEL_ENV !== 'production' || !origenCanonico(origen) ||
      typeof secreto !== 'string' || !/^[ -~]{32,256}$/.test(secreto) || secreto.trim() !== secreto) {
    return fallo(503, 'servicio_no_configurado', 'Este despliegue todavía no tiene configurado el estudio.');
  }
  const host = request.headers.get('host');
  if (url.origin !== origen || url.username || url.password || (host !== null && host.toLowerCase() !== url.host)) {
    return fallo(421, 'origen_invalido', 'Abre CUTGC desde el dominio de tu estudio.');
  }
  let backend;
  try {
    const response = await consultar(origen + '/api/vercel/transport', {method:'GET',
      headers:{accept:'application/json', 'x-corte-runtime-secret':secreto},
      redirect:'error', cache:'no-store', signal:AbortSignal.timeout(19_000)});
    if (response.status !== 200 || response.redirected ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw Error('Transporte no disponible');
    }
    const {origin} = await response.json();
    if (typeof origin !== 'string' || !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.run$/.test(origin) ||
        new URL(origin).origin !== origin) throw Error('Origen de sesión inesperado');
    backend = origin;
  } catch {
    return fallo(503, 'conexion_no_disponible', 'El servicio de CUTGC no está disponible. Vuelve a intentarlo.');
  }
  return reescribir(new URL(url.pathname + url.search, backend), cabecerasParaFlask(request.headers, secreto));
}

export default function middleware(request) {
  return dirigirCarga(request, {CUTGC_WEB_ORIGIN:process.env.CUTGC_WEB_ORIGIN, VERCEL_ENV:process.env.VERCEL_ENV,
    CORTE_VERCEL_RUNTIME_SECRET:process.env.CORTE_VERCEL_RUNTIME_SECRET});
}
