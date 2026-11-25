import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const htmlEstudio = '<html><title>CUTGC</title><div id="raiz"></div></html>';
const htmlVisor = '<html><meta name="cutgc-publico"><title>Ver un video</title></html>';
async function construir(t, entorno, env = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cutgc-rutas-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dist = join(dir, 'ui/dist');
  const publico = join(dir, 'ui/.vercel-publico');
  const salida = join(dir, '.vercel/output');
  await mkdir(dist, { recursive: true });
  await mkdir(publico, { recursive: true });
  await mkdir(join(dir, 'scripts'));
  await cp(join(repo, 'scripts/preparar_vercel.mjs'), join(dir, 'scripts/preparar_vercel.mjs'));
  await writeFile(join(dir, 'scripts/empaquetar_gateway_vercel.mjs'),
    "import { access } from 'node:fs/promises'; await access('.vercel/output/config.json');");
  await cp(join(repo, 'firebase.json'), join(dir, 'firebase.json'));
  await writeFile(join(publico, 'ver-publicacion.html'), htmlVisor);
  await writeFile(join(publico, 'csp.txt'), "default-src 'none'; connect-src 'none'");
  await writeFile(join(dist, 'index.html'), htmlEstudio);
  await mkdir(join(dist, 'assets'));
  await mkdir(join(dist, 'estudio'));
  await writeFile(join(dist, 'tema-inicial.js'), '');
  await writeFile(join(dist, 'favicon.svg'), '<svg/>');
  await mkdir(join(salida, 'functions/api/cutgc.func'), { recursive: true });
  await writeFile(join(salida, 'functions/api/cutgc.func/index.mjs'), '// función del mismo despliegue');
  execFileSync(process.execPath, ['scripts/preparar_vercel.mjs'], {
    stdio: 'pipe',
    cwd: dir, env: { ...process.env, VERCEL_ENV: entorno, CUTGC_WEB_ORIGIN: '', CUTGC_VERCEL_KEEPALIVE: '', CRON_SECRET: '', CUTGC_VERCEL_RELEASE_DIR: '', ...env },
  });
  const { version, routes, crons } = JSON.parse(await readFile(join(salida, 'config.json'), 'utf8'));
  assert.equal(version, 3);
  return { salida, routes, crons };
}

// Resuelve los campos de una ruta v3: el fichero o la función seleccionados y el path que ve el runtime.
function resolver(routes, recurso, archivos = new Set(), method = 'GET') {
  const url = new URL(recurso, 'https://cutgc.example');
  const path = url.pathname;
  const headers = {};
  for (const route of routes) {
    if (route.handle === 'filesystem') {
      if (archivos.has(path)) return { dest: path, headers };
      continue;
    }
    if (route.methods && !route.methods.includes(method)) continue;
    const re = new RegExp('^(?:' + route.src + ')$');
    if (!re.test(path)) continue;
    for (const [clave, valor] of Object.entries(route.headers || {})) headers[clave] = path.replace(re, valor);
    if (route.continue) continue;
    if (route.status) return { status: route.status, headers };
    const dest = path.replace(re, route.dest);
    const transform = route.transforms?.find(item => item.type === 'request.path' && item.op === 'set');
    return { dest, headers, runtime: transform ? path.replace(re, transform.args) + url.search : undefined };
  }
  return { status: 404, headers };
}

test('el perfil WIF de producción conserva el producto y rechaza modos ambiguos antes del build', async t => {
  const entorno = {
    CUTGC_WIF_PRODUCCION: '1', CUTGC_RUNTIME_GOOGLE_WIF: '1', CUTGC_WEB_ORIGIN: 'https://cutgc-estudio.vercel.app',
  };
  const { salida, routes, crons } = await construir(t, 'production', entorno);
  assert.equal(resolver(routes, '/api/notas').runtime, '/api/notas');
  assert.equal(resolver(routes, '/ver').dest, '/ver-publicacion.html');
  assert.equal(await readFile(join(salida, 'static/ver-publicacion.html'), 'utf8'), htmlVisor);
  assert.ok(routes.some(r => r.middlewarePath === 'cutgc-upload'));
  assert.equal(crons, undefined);
  for (const cambio of [
    { CUTGC_RUNTIME_GOOGLE_WIF: '0' }, { CUTGC_WIF_PRODUCCION: '0' },
    { CUTGC_ENSAYO_ACCESO: '1' }, { CUTGC_ENSAYO_FRIO: '1' },
    { CUTGC_WEB_ORIGIN: 'https://cutgc-estudio-ensayo.vercel.app' },
  ]) {
    await assert.rejects(construir(t, 'production', { ...entorno, ...cambio }), /WIF/);
  }
  await assert.rejects(construir(t, 'preview', entorno), /WIF/);
});

test('el ensayo sólo distribuye la interfaz de acceso y las rutas de sesión', async t => {
  const { routes, crons, salida } = await construir(t, 'production', {
    CUTGC_ENSAYO_ACCESO: '1', CUTGC_VERCEL_KEEPALIVE: '1', CUTGC_VERCEL_RELEASE_DIR: 'ignorado',
  });
  assert.equal(crons, undefined);
  assert.ok(routes.every(r => !r.middlewarePath && r.status === undefined));
  assert.deepEqual(routes.at(-1), { handle: 'filesystem' });
  for (const path of ['/api/health', '/api/cloud/config', '/api/cloud/session']) {
    assert.equal(resolver(routes, path).runtime, path);
    assert.equal(resolver(routes, path, new Set(), 'POST').status, 404);
  }
  for (const path of ['/api/cloud/login', '/api/cloud/logout']) {
    assert.equal(resolver(routes, path, new Set(), 'POST').runtime, path);
    assert.equal(resolver(routes, path).status, 404);
  }
  for (const path of ['/api/vercel/keepalive', '/api/vercel/transport', '/api/push/test', '/api/cutgc', '/oauth/shop', '/img/v/5', '/ver']) {
    assert.equal(resolver(routes, path).status, 404);
  }
  assert.equal(resolver(routes, '/').dest, '/index.html');
  assert.equal(await readFile(join(salida, 'static/index.html'), 'utf8'), htmlEstudio);
  await assert.rejects(readFile(join(salida, 'static/ver-publicacion.html')), { code:'ENOENT' });
});

for (const entorno of ['preview', 'production']) {
  test(entorno + ': la raíz carga el estudio y /ver conserva el visor sin sesión', async t => {
    const { routes, salida, crons } = await construir(t, entorno);
    assert.equal(crons, undefined);
    assert.equal(await readFile(join(salida, 'static/index.html'), 'utf8'), htmlEstudio);
    assert.equal(await readFile(join(salida, 'static/ver-publicacion.html'), 'utf8'), htmlVisor);
    for (const ruta of ['/', '/index.html', '/acceso-windows', '/acceso-windows/?state=a', '/conectar-dispositivo/?user_code=ABCD-EFGH', '/conexion/tendencias', '/estudio/tendencias/']) {
      const { dest, headers } = resolver(routes, ruta);
      assert.equal(dest, '/index.html');
      assert.match(headers['Content-Security-Policy'], /script-src 'self'/);
      assert.match(headers['Cache-Control'], /no-store/);
      assert.equal(headers['X-Frame-Options'], 'DENY');
      assert.match(headers['Permissions-Policy'], /camera=\(\)/);
    }
    for (const ruta of ['/ver', '/ver/', '/ver-publicacion.html']) {
      const { dest, headers } = resolver(routes, ruta);
      assert.equal(dest, '/ver-publicacion.html');
      assert.equal(headers['Content-Security-Policy'], "default-src 'none'; connect-src 'none'; frame-ancestors 'none'");
      assert.match(headers['Cache-Control'], /no-store/);
    }
    assert.equal(resolver(routes, '/conectar-dispositivo/?user_code=ABCD-EFGH').headers.Location, undefined);
    assert.ok(routes.every(route => !route.has && !route.dest?.startsWith('http')));
  });
}

test('la función del propio despliegue recibe el pathname original y la consulta intacta', async t => {
  const { routes, salida } = await construir(t, 'preview');
  const rutas = ['/api', '/img/', '/oauth/tiktok?state=abc&code=a%2Bb', '/img/v/123?v=2', '/api/ventas/pedidos?f=a&f=b&f=&path=%2Fotra', '/api/tiendas/caf%C3%A9/productos'];
  for (const ruta of rutas) {
    const { dest, runtime, headers } = resolver(routes, ruta);
    assert.equal(dest, '/api/cutgc');
    assert.equal(runtime, ruta);
    assert.match(headers['Cache-Control'], /no-store/);
  }
  const dinamica = routes.find(r => r.dest === '/api/cutgc');
  assert.deepEqual(dinamica.transforms, [{ type: 'request.path', op: 'set', args: '/$1' }]);
  assert.equal(dinamica.methods, undefined);
  assert.equal(await readFile(join(salida, 'functions/api/cutgc.func/index.mjs'), 'utf8'), '// función del mismo despliegue');
  for (const ruta of ['/api/cutgc', '/api/cutgc/?x=/api/ventas', '/cutgc-upload', '/apiX/foo', '/oauth-otro', '/imgextra', '/no-existe']) {
    assert.equal(resolver(routes, ruta).status, 404);
  }
});

test('las subidas de cuerpo grande pasan primero por Edge; el resto y el transporte privado llegan a Node', async t => {
  const { routes } = await construir(t, 'production');
  const indiceGateway = routes.findIndex(route => route.dest === '/api/cutgc');
  const middleware = routes.slice(0, indiceGateway).filter(route => route.middlewarePath === 'cutgc-upload' && route.continue);
  const procesa = (method, path) => middleware.some(route => route.methods.includes(method) && new RegExp(route.src).test(path));
  for (const path of ['/api/publicaciones/shop/archivo', '/api/cloud/import', '/api/ia/codex/completar', '/api/ia/codex/importar']) {
    assert.ok(procesa('POST', path));
    assert.ok(!procesa('GET', path));
  }
  const parte = '/api/publicaciones/shop/archivo/' + 'a'.repeat(40) + '/partes/2';
  assert.ok(procesa('PUT', parte));
  assert.ok(!procesa('POST', parte));
  assert.ok(!procesa('GET', '/api/vercel/transport'));
  assert.equal(resolver(routes, '/api/vercel/transport').dest, '/api/cutgc');
  assert.equal(JSON.parse(await readFile(join(repo, 'vercel.json'), 'utf8')).skipMiddlewareRequestBody, true);
});

test('solo el Production activado registra el cron autenticado, sin empaquetar el secreto', async t => {
  const env = { CUTGC_VERCEL_KEEPALIVE: '1', CRON_SECRET: 'solo-ensayo-keepalive' };
  const produccion = await construir(t, 'production', env);
  assert.deepEqual(produccion.crons, [{ path: '/api/vercel/keepalive', schedule: '*/5 * * * *' }]);
  assert.equal(resolver(produccion.routes, produccion.crons[0].path).dest, '/api/cutgc');
  assert.doesNotMatch(await readFile(join(produccion.salida, 'config.json'), 'utf8'), /solo-ensayo-keepalive/);
  assert.equal((await construir(t, 'preview', env)).crons, undefined);
  await assert.rejects(construir(t, 'production', { CUTGC_VERCEL_KEEPALIVE: '1' }), /requiere CRON_SECRET/);
});

test('legales, recursos del estudio, caché de assets y 404 permanecen diferenciados', async t => {
  const { routes } = await construir(t, 'production');
  assert.equal(resolver(routes, '/diseno').headers.Location, '/diseno/');
  for (const path of ['/creadores', '/creadores/privacidad', '/creadores/terminos', '/creadores/guia', '/diseno']) {
    assert.equal(resolver(routes, path + '/').dest, path + '/index.html');
  }
  const archivos = new Set(['/assets/index-aBcdE123.js', '/estudio/portada.webp', '/tema-inicial.js', '/favicon.svg', '/tiktokCwL8fsoG1xVXfERSgIu124qLZHMVdUI2.txt']);
  for (const path of archivos) {
    const { dest, headers } = resolver(routes, path, archivos);
    assert.equal(dest, path);
    assert.match(headers['Cache-Control'], path.startsWith('/assets/') ? /immutable/ : /no-store/);
  }
  assert.equal(resolver(routes, '/assets/no-existe.js', archivos).status, 404);
  for (const antigua of ['/descargas', '/descargas/', '/descargas/CUTGC-Android-2.4.28.apk', '/descargas/CUTGC-Windows-2.4.28.zip']) {
    assert.equal(resolver(routes, antigua, archivos).headers.Location, '/creadores/#descargas');
  }
  const apk = '/descargas/CUTGC-2.7.0-dev.apk';
  assert.equal(resolver(routes, apk, new Set([apk])).dest, apk);
});
