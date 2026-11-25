// Directorio privado de la Function para Build Output API v3. El runtime Python se publica como snapshot.
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const servicio = join(repo, 'vercel');
const cargar = createRequire(join(servicio, 'package.json'));
const { build } = cargar('esbuild');
const funciones = join(repo, '.vercel/output/functions/api');
const destino = join(funciones, 'cutgc.func');
const sdk = JSON.parse(await readFile(join(servicio, 'node_modules/@vercel/sandbox/package.json'), 'utf8'));
const manifiesto = JSON.parse(await readFile(join(servicio, 'package.json'), 'utf8'));
if (sdk.version !== manifiesto.dependencies['@vercel/sandbox']) throw Error('Instala el SDK desde vercel/package-lock.json.');
await mkdir(funciones, {recursive: true});
const staging = await mkdtemp(join(funciones, '.cutgc-'));
try {
  for (const archivo of ['index.mjs', 'gateway.mjs', 'sandbox.mjs', 'wif.mjs', 'recursos-fijados.mjs', 'huellas-recursos.json']) {
    await cp(join(servicio, 'backend', archivo), join(staging, archivo));
  }
  if (process.env.CUTGC_ENSAYO_FRIO === '1') {
    for (const archivo of ['frio.mjs', 'overlay-frio.mjs']) {
      await cp(join(servicio, 'backend', archivo), join(staging, archivo));
    }
    await cp(join(repo, 'cloud/ensayo_acceso.py'), join(staging, 'ensayo_acceso.py'));
  }
  // Lambda deshabilita require(ESM). El SDK de Drive usa require() con @workflow/serde, que sólo publica ESM.
  // Compilar el grafo completo elimina ese cruce de formatos también para las demás dependencias transitivas.
  const paquete = await build({
    absWorkingDir: servicio, entryPoints: [cargar.resolve('@vercel/sandbox')], bundle: true,
    outfile: join(staging, 'sandbox-sdk.cjs'), target: 'node24', platform: 'node', format: 'cjs',
    metafile: true, legalComments: 'inline', logLevel: 'silent',
  });
  const externos = Object.values(paquete.metafile.outputs).flatMap(salida => salida.imports);
  if (externos.some(entrada => entrada.external && !isBuiltin(entrada.path))) {
    throw Error('El paquete del SDK conserva dependencias externas ajenas a Node.');
  }
  const deps = join(servicio, 'node_modules');
  await cp(deps, join(staging, 'node_modules'), {
    recursive: true, filter: (src) => {
      const partes = relative(deps, src).split(sep);
      return !partes.includes('.bin') && partes[0] !== 'esbuild' && partes[0] !== '@esbuild';
    },
  });
  // Ejecuta el mismo cargador que la Function con las restricciones de módulos del runtime de Lambda.
  execFileSync(process.execPath, ['--no-experimental-require-module', '--no-experimental-detect-module',
    '--input-type=module', '-e',
    "import {cargarSdkRuntime} from './sandbox.mjs'; cargarSdkRuntime();",
  ], {cwd:staging, env:{NODE_ENV:'production'}, stdio:'inherit'});
  await writeFile(join(staging, '.vc-config.json'), JSON.stringify({
    runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false,
    supportsResponseStreaming: true, maxDuration: 300,
  }, null, 2) + '\n');
  await rm(destino, {recursive: true, force: true});
  await rename(staging, destino);
} finally {
  await rm(staging, {recursive: true, force: true});
}

if (process.env.CUTGC_ENSAYO_ACCESO === '1') {
  await rm(join(dirname(funciones), 'cutgc-upload.func'), { recursive: true, force: true });
} else {
  await import('./empaquetar_middleware_vercel.mjs');
}
