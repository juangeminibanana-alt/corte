/** Build Output API v3. Cada host sirve su estudio, su visor público y su función de CUTGC. */
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entrada = resolve(raiz, 'ui/dist');
const publico = resolve(raiz, 'ui/.vercel-publico');
const salida = resolve(raiz, '.vercel/output');
const estaticos = resolve(salida, 'static');

const firebase = JSON.parse(await readFile(resolve(raiz, 'firebase.json'), 'utf8'));
const headers = Object.fromEntries(firebase.hosting.headers[0].headers.map(({ key, value }) => [key, value]));
const ensayo = process.env.CUTGC_ENSAYO_ACCESO === '1';
// La identidad delegada también existe en producción. Sólo el ensayo reduce las rutas públicas.
const produccionWif = process.env.CUTGC_WIF_PRODUCCION;
const wif = process.env.CUTGC_RUNTIME_GOOGLE_WIF;
if (produccionWif !== undefined && produccionWif !== '0') {
  const ensayoActivo = [process.env.CUTGC_ENSAYO_ACCESO, process.env.CUTGC_ENSAYO_FRIO]
    .some(valor => valor !== undefined && valor !== '0');
  if (produccionWif !== '1' || wif !== '1' || ensayoActivo ||
      process.env.VERCEL_ENV !== 'production' || process.env.CUTGC_WEB_ORIGIN !== 'https://cutgc-estudio.vercel.app') {
    throw new Error('El perfil de compilación WIF de producción requiere su origen canónico y las dos opciones de producción.');
  }
} else if (wif === '1' && !ensayo) {
  throw new Error('La selección de WIF requiere un perfil de producción o ensayo explícito.');
}
const cspPublica = ensayo ? '' : (await readFile(resolve(publico, 'csp.txt'), 'utf8')).trim() + "; frame-ancestors 'none'";
const routes = [
  { src: '/(.*)', headers, continue: true },
  { src: '^/(?:api/cutgc|cutgc-upload)/?$', status: 404 },
  { src: '^/api/(?:publicaciones/shop/archivo|cloud/import|ia/codex/(?:completar|importar))$', methods: ['POST'], middlewarePath: 'cutgc-upload', continue: true },
  { src: '^/api/comunidad/comentarios/hilos/[A-Za-z0-9._~-]{1,900}/mensajes/foto$', methods: ['POST'], middlewarePath: 'cutgc-upload', continue: true },
  { src: '^/api/publicaciones/shop/archivo/[a-f0-9]{40}/partes/[0-9]+$', methods: ['PUT'], middlewarePath: 'cutgc-upload', continue: true },
  // dest selecciona la función. request.path le entrega la ruta de negocio; la query del visitante sigue intacta.
  {
    src: '^/((?:api|img|oauth)(?:/.*)?)$',
    dest: '/api/cutgc',
    transforms: [{ type: 'request.path', op: 'set', args: '/$1' }],
  },
  { src: '^/(?:ver/?|ver-publicacion\\.html)$', headers: { 'Content-Security-Policy': cspPublica }, dest: '/ver-publicacion.html' },
  { src: '^/(?:|index\\.html|(?:acceso-windows|conectar-dispositivo|(?:conexion|estudio)/tendencias)/?)$', dest: '/index.html' },
  { src: '^/assets/[^/]+-[A-Za-z0-9_-]{8,}\\.(?:js|css|woff2?|png|jpe?g|webp|avif|svg|ico)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
  { src: '^/diseno$', status: 308, headers: { Location: '/diseno/' } },
  { src: '^/(diseno|creadores|creadores/privacidad|creadores/terminos|creadores/guia)/?$', dest: '/$1/index.html' },
  { handle: 'filesystem' },
  { src: '^/descargas(?:/[^/]+\\.(?:zip|apk))?/?$', status: 302, headers: { Location: '/creadores/#descargas' } },
  { src: '/(.*)', status: 404 },
];
// El candidato protegido sirve el mismo cliente web. Sólo las rutas del login llegan a la Function.
const rutasEnsayo = [
  { src: '/(.*)', headers, continue: true },
  ...[
    ['^/(api/(?:health|cloud/(?:config|session)))$', ['GET', 'HEAD']],
    ['^/(api/cloud/(?:login|logout))$', ['POST']],
  ].map(([src, methods]) => ({
    src, methods, dest: '/api/cutgc',
    transforms: [{ type: 'request.path', op: 'set', args: '/$1' }],
  })),
  { src: '^/(?:|index\\.html)$', methods: ['GET', 'HEAD'], dest: '/index.html' },
  // Las rutas sin archivo reciben el 404 de Vercel. La Function conserva su propio estado HTTP.
  { handle: 'filesystem' },
];
const config = { version: 3, routes: ensayo ? rutasEnsayo : routes };
// Production Pro/Enterprise: activar explícitamente CUTGC_VERCEL_KEEPALIVE=1 y configurar CRON_SECRET.
// La configuración predeterminada de Hobby y la de previews omiten el cron de alta frecuencia.
if (!ensayo && process.env.VERCEL_ENV === 'production' && process.env.CUTGC_VERCEL_KEEPALIVE === '1') {
  if (!process.env.CRON_SECRET) throw new Error('CUTGC_VERCEL_KEEPALIVE requiere CRON_SECRET.');
  config.crons = [{ path: '/api/vercel/keepalive', schedule: '*/5 * * * *' }];
}

await mkdir(salida, { recursive: true });
const nuevo = await mkdtemp(resolve(salida, 'static-build-'));
try {
  if (ensayo) {
    for (const nombre of ['index.html', 'assets', 'estudio', 'tema-inicial.js', 'favicon.svg']) {
      await cp(resolve(entrada, nombre), resolve(nuevo, nombre), { recursive: true });
    }
  } else {
    await cp(entrada, nuevo, { recursive: true });
    await cp(resolve(publico, 'ver-publicacion.html'), resolve(nuevo, 'ver-publicacion.html'));
  }
  await rm(resolve(nuevo, 'descargas'), { recursive: true, force: true });
  if (!ensayo && process.env.VERCEL_ENV === 'production' && process.env.CUTGC_VERCEL_RELEASE_DIR) {
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
      resolve(raiz, 'scripts/descargas_vercel.py'), resolve(raiz, process.env.CUTGC_VERCEL_RELEASE_DIR),
      nuevo, process.env.CUTGC_WEB_ORIGIN || '',
    ], { stdio: 'inherit' });
  }
  await rm(estaticos, { recursive: true, force: true });
  await rename(nuevo, estaticos);
  await writeFile(resolve(salida, 'config.json'), JSON.stringify(config, null, 2) + '\n');
} finally {
  await rm(nuevo, { recursive: true, force: true });
}

await import('./empaquetar_gateway_vercel.mjs');

if (!ensayo && process.env.CUTGC_INVENTARIO_GOOGLE === '1') {
  const { ejecutarInventarioDeBuild } = await import('../vercel/operacion/inventario-google.mjs');
  await ejecutarInventarioDeBuild();
}
