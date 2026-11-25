import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,symlink,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepararOverlayFrio,SHA_SNAPSHOT,SHA_ENSAYO_FRIO} from './overlay-frio.mjs';

const hash = body => createHash('sha256').update(body).digest('hex');
async function fixture(t, base) {
  const root=await mkdtemp(join(tmpdir(),'cutgc-overlay-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cloud=join(root,'cloud'),target=join(cloud,'ensayo_acceso.py');
  await mkdir(cloud);
  let calls=0;
  const session={async runCommand(opts) {
    calls++;
    assert.equal(opts.cwd,'/vercel/sandbox/corte-runtime');
    assert.equal(opts.cmd,'./.venv/bin/python');
    assert.deepEqual(opts.args.slice(0,3),['-I','-B','-c']);
    assert.equal(opts.args.at(-2),SHA_SNAPSHOT);
    assert.equal(opts.args.at(-1),SHA_ENSAYO_FRIO);
    const args=[...opts.args];  // El instalador real opera sobre una revisión previa sintética en este caso local.
    if (base) args[args.length-2]=hash(base);
    return new Promise((resolve,reject)=>{
      const child=spawn('python3',args,{cwd:root,stdio:['pipe','ignore','ignore']});
      child.once('error',reject);
      child.once('close',code=>resolve({exitCode:code}));
      opts.stdin.pipe(child.stdin);
    });
  }};
  return {root,cloud,target,session,calls:()=>calls};
}

test('dos funciones instalan bytes idénticos y la repetición preserva su archivo',async t=>{
  const base=Buffer.from('revision original de prueba\n');
  const f=await fixture(t,base);
  await writeFile(f.target,base,{mode:0o644});
  await Promise.all([prepararOverlayFrio(f.session),prepararOverlayFrio(f.session)]);
  const revision=await stat(f.target);
  assert.equal(hash(await readFile(f.target)),SHA_ENSAYO_FRIO);
  await prepararOverlayFrio(f.session);
  const final=await stat(f.target);
  assert.deepEqual([final.ino,final.mtimeMs],[revision.ino,revision.mtimeMs]);
  assert.deepEqual(await readdir(f.cloud),['ensayo_acceso.py']);
});

test('revisión anterior desconocida y enlaces fallan antes de sustituir bytes',async t=>{
  const f=await fixture(t);
  const ajena=Buffer.from('no tocar\n');
  await writeFile(f.target,ajena);
  await assert.rejects(prepararOverlayFrio(f.session),/módulo de aislamiento/);
  assert.deepEqual(await readFile(f.target),ajena);
  const externa=join(f.root,'externa');
  await writeFile(externa,ajena);
  await rm(f.target);await symlink(externa,f.target);
  await assert.rejects(prepararOverlayFrio(f.session),/módulo de aislamiento/);
  assert.deepEqual(await readFile(externa),ajena);
});
