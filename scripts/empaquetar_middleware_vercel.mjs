// Build Output API v3. El secreto se resuelve en ejecución por nombre.
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const funciones = join(raiz, '.vercel/output/functions');
const destino = join(funciones, 'cutgc-upload.func');
await mkdir(funciones, {recursive:true});
const staging = await mkdtemp(join(funciones, '.cutgc-upload-'));
try {
  await copyFile(join(raiz, 'vercel/backend/cargas-edge.mjs'), join(staging, 'index.js'));
  await writeFile(join(staging, '.vc-config.json'), JSON.stringify({
    runtime:'edge', entrypoint:'index.js',
    envVarsInUse:['CUTGC_WEB_ORIGIN', 'VERCEL_ENV', 'CORTE_VERCEL_RUNTIME_SECRET'],
  }, null, 2) + '\n');
  await rm(destino, {recursive:true, force:true});
  await rename(staging, destino);
} finally {
  await rm(staging, {recursive:true, force:true});
}
