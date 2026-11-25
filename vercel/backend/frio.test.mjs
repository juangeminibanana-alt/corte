import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chmod, link, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {test} from 'node:test';
import {clavesFrio} from './frio.mjs';

const campos = ['CORTE_VERCEL_RUNTIME_SECRET','CORTE_SESSION_SECRET','CORTE_ENCRYPTION_KEY'];
const oficial = '/dev/shm/cutgc-ensayo-frio/nonce';
const mensaje = 'No se pudieron preparar las claves temporales de la sesión.';

// El mock sólo traduce el nombre fijo al directorio de la sesión simulada y el
// ejecutable a Python local. El montaje, permisos, publicación y flock son reales.
async function sesionLocal(t, barrera = false) {
  const carpeta = await mkdtemp('/dev/shm/cutgc-frio-test-');
  t.after(() => rm(carpeta, {recursive:true, force:true}));
  const hijos = [], lecturas = [];
  const sdk = {
    async runCommand({cmd,args,...extra}) {
      assert.equal(cmd, 'python3.13');
      assert.deepEqual(Object.keys(extra), []);
      assert.deepEqual(args.slice(0,3), ['-I','-B','-c']);
      assert.equal(args.at(-1), 'cutgc-ensayo-frio');
      const ejecutar = [...args];
      ejecutar[ejecutar.length-1] = basename(carpeta);
      if (barrera) ejecutar[3] = 'import sys\nsys.stdin.buffer.read(1)\n' + ejecutar[3];
      const hijo = spawn('python3', ejecutar, {stdio:['pipe','pipe','pipe']});
      hijos.push(hijo);
      let bytes = 0;
      for (const canal of [hijo.stdout,hijo.stderr]) canal.on('data', datos => { bytes += datos.length; });
      const fin = new Promise((resolve,reject) => {
        hijo.once('error', reject);
        hijo.once('close', codigo => {
          if (bytes !== 0) return reject(new Error('El helper generó salida.'));
          resolve({exitCode:codigo});
        });
      });
      if (!barrera) hijo.stdin.end();
      else if (hijos.length === 2) for (const pendiente of hijos) pendiente.stdin.end('1');
      return fin;
    },
    async readFileToBuffer({path}) {
      assert.equal(path, oficial);
      const buffer = await readFile(join(carpeta,'nonce'));
      lecturas.push(buffer);
      return buffer;
    },
  };
  return {sdk,carpeta,hijos,lecturas};
}

test('dos procesos de una sesión derivan las mismas claves y otra sesión obtiene claves distintas', async t => {
  const primera = await sesionLocal(t, true);
  await rm(primera.carpeta, {recursive:true});
  const [a,b] = await Promise.all([clavesFrio(primera.sdk),clavesFrio(primera.sdk)]);
  assert.equal(new Set(primera.hijos.map(h => h.pid)).size, 2);
  const fichero = await stat(join(primera.carpeta,'nonce'));
  assert.ok(fichero.isFile() && fichero.size === 32 && fichero.nlink === 1);
  assert.equal(fichero.uid,process.geteuid());
  assert.equal(fichero.mode & 0o7777,0o600);
  assert.equal((await stat(primera.carpeta)).mode & 0o7777,0o700);
  const segunda = await sesionLocal(t);
  await rm(segunda.carpeta, {recursive:true});
  const c = await clavesFrio(segunda.sdk);
  assert.deepEqual(Object.keys(a).sort(), [...campos].sort());
  assert.equal(new Set(Object.values(a)).size, campos.length);
  for (const campo of campos) {
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(a[campo]));
    assert.ok(a[campo] === b[campo]);
    assert.ok(c[campo] !== a[campo]);
  }
  assert.equal(primera.lecturas.length, 2);
  assert.ok([...primera.lecturas,...segunda.lecturas].every(buf => buf.every(octeto => octeto === 0)));
});

test('rechaza otro tipo, enlaces y permisos de archivo o directorio antes de pedir el contenido al SDK', async t => {
  const s = await sesionLocal(t);
  const nonce = join(s.carpeta,'nonce'), otro = join(s.carpeta,'otro');
  await writeFile(otro, Buffer.alloc(32), {mode:0o600});
  for (const crear of [
    () => symlink(otro,nonce), () => link(otro,nonce),
    () => writeFile(nonce, Buffer.alloc(1), {mode:0o600}),
    async () => { await writeFile(nonce, Buffer.alloc(32)); await chmod(nonce,0o644); },
  ]) {
    await crear();
    await assert.rejects(() => clavesFrio(s.sdk), {message:mensaje});
    await unlink(nonce);
  }
  await chmod(s.carpeta,0o750);
  await assert.rejects(() => clavesFrio(s.sdk), {message:mensaje});
  await chmod(s.carpeta,0o700);
  await rm(s.carpeta, {recursive:true});
  const segunda = await sesionLocal(t);
  await symlink(segunda.carpeta,s.carpeta);
  await assert.rejects(() => clavesFrio(s.sdk), {message:mensaje});
  assert.equal(s.lecturas.length,0);
});

test('los fallos del SDK o un nonce incompleto se devuelven sin detalles privados', async () => {
  let leido = false;
  const error = () => { throw Error('detalle privado del SDK'); };
  await assert.rejects(() => clavesFrio({runCommand:error,readFileToBuffer:() => { leido=true; }}), {message:mensaje});
  assert.equal(leido,false);
  const incompleto = Buffer.alloc(7,1);
  for (const leer of [error, () => null, () => incompleto]) {
    await assert.rejects(() => clavesFrio({runCommand:async () => ({exitCode:0}),readFileToBuffer:leer}), {message:mensaje});
  }
  assert.ok(incompleto.every(octeto => octeto === 0));
});
