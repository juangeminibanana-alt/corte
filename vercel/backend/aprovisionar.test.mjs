import '../pruebas/usar-recursos-sinteticos.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
const { crearSnapshot, discoNuevo, drenar, probarPersistencia, restaurar } = await import('./aprovisionar.mjs');

const fixtureHash = bytes => createHash('sha256').update(bytes).digest('hex');
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(),'cutgc-provision-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('un SDK local ejecuta la recepción por stdin, la comprobación y la preparación real del tar',async t=>{
  const dir = await temp(t);
  const source = join(dir,'origen');
  const target = join(dir,'runtime');
  const archive = join(dir,'runtime.tar.gz');
  const input = join(dir,'entrada');
  await mkdir(source);
  await writeFile(join(source,'prepare.sh'),'#!/bin/sh\nset -eu\nprintf "preparado" > listo\n',{mode:0o700});
  execFileSync('tar',['czf',archive,'-C',source,'.']);
  const sha = fixtureHash(await readFile(archive));
  let options, captured = false;
  const sdk = {Sandbox:{ async create(params) {
    options = params;
    return {currentSession() { return {async runCommand({cmd,args,stdin,cwd}) {
      const child = spawn(cmd === 'python3.13' ? 'python3' : cmd,
        args.map(a=> a === '/tmp/cutgc-input' ? input : a === '/vercel/sandbox/corte-runtime' ? target : a),
        {cwd:cwd ? target : dir, stdio:['pipe','ignore','pipe']});
      if (stdin) stdin.pipe(child.stdin); else child.stdin.end();
      const errors = [];
      child.stderr.on('data',b=>errors.push(b));
      return await new Promise((resolve,reject)=>{
        child.once('error',reject);
        child.once('close',code=>code ? reject(new Error(Buffer.concat(errors).toString())) : resolve({exitCode:code}));
      });
    }}; }, async snapshot({expiration}) {
      assert.equal(expiration,0);
      assert.equal(await readFile(join(target,'listo'),'utf8'),'preparado');
      captured = true;
      return {snapshotId:'snap_demo'};
    }, async stop() {assert.fail('el snapshot ya detiene la sesión');} };
  }}};
  await assert.rejects(crearSnapshot(archive,'0'.repeat(64),'iad1',sdk),/huella/);
  assert.equal(options,undefined);
  const id = await crearSnapshot(archive,sha,'iad1',sdk);
  assert.equal(id,'snap_demo');
  assert.ok(captured);
  assert.deepEqual(options.ports,[]);
  assert.equal(options.mounts,undefined);
  assert.equal(options.env,undefined);
  assert.equal(options.networkPolicy,'deny-all');
});

test('el build que resuelve dependencias admite los hosts del intérprete fijado y PyPI', async t => {
  const dir = await temp(t);
  const bytes = Buffer.from('fixture de configuración');
  const path = join(dir,'entrada.tar.gz');
  await writeFile(path,bytes);
  let policy;
  const sdk = {Sandbox:{async create({networkPolicy}) { policy = networkPolicy; throw Error('fin de la prueba'); }}};
  await assert.rejects(crearSnapshot(path,fixtureHash(bytes),'iad1',sdk,true),/fin de la prueba/);
  assert.deepEqual(policy.allow.sort(), [
    'files.pythonhosted.org','github.com','pypi.org','release-assets.githubusercontent.com','releases.astral.sh',
  ]);
});

test('una restauración con fallo detiene la sesión temporal y conserva el Drive',async t=>{
  const dir = await temp(t);
  const path = join(dir,'prueba.zip');
  const content = Buffer.from('archivo sintético');
  await writeFile(path,content);
  const drive={name:'archivo',region:'iad1'};
  let stopped=false;
  const received=[];
  const sdk={Drive:{get:async()=>drive},Sandbox:{async create(options){
    assert.deepEqual(options.mounts,{'/mnt/corte':drive});
    assert.equal(options.persistent,false);
    assert.deepEqual(options.ports,[]);
    assert.equal(options.env,undefined);
    return {currentSession(){return {async runCommand(command){
      if (command.stdin) {
        for await (const chunk of command.stdin) received.push(chunk);
        return {exitCode:0};
      }
      assert.deepEqual(command.args,['-m','cloud.vercel_runtime.traslado','restaurar','/tmp/cutgc-input','/mnt/corte']);
      return {exitCode:1};
    }};}, async stop(){stopped=true;}};
  }}};
  await assert.rejects(restaurar(path,fixtureHash(content),'archivo','snap_2',sdk),/sin validar/);
  assert.deepEqual(Buffer.concat(received),content);
  assert.equal(stopped,true);
});

test('el alta explícita no modifica Drives existentes y comprueba región',async()=>{
  let missing=false;
  const sdk={Drive:{async get(){if(missing) throw Object.assign(new Error(),{response:{status:404}});return {};},
    async getOrCreate(params){assert.ok(missing);return params;}}};
  await assert.rejects(discoNuevo('qa-drive','iad1',sdk),/existe/);
  missing=true;
  assert.equal(await discoNuevo('qa-drive','iad1',sdk),'qa-drive');
});

test('la restauración de producción comprueba la identidad y el aislamiento antes de transferir datos', async t => {
  const path = join(await temp(t), 'estado.zip');
  const bytes = Buffer.from('datos sintéticos de restauración');
  await writeFile(path, bytes);
  const sha = fixtureHash(bytes);
  const drive = {
    name:'cutgc-estudio', region:'iad1', projectId:'prj_proyectoFixture',
    driveId:'drive_operativoFixture', currentSandboxName:null, currentSessionId:null,
  };
  let metadata = drive;
  let creates = 0, stops = 0, streams = 0;
  const session = {
    sourceSnapshotId:'snap_integrado', networkPolicy:'deny-all',
    async runCommand(command) {
      if (command.stdin) {
        const chunks = [];
        for await (const chunk of command.stdin) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), bytes);
        streams++;
      }
      return {exitCode:0};
    },
  };
  const sdk = {
    Drive:{get:async () => metadata},
    Sandbox:{async create() {
      creates++;
      return {region:'iad1', persistent:false, mounts:{'/mnt/corte':{drive:drive.name, mode:'read-write'}},
        currentSession:() => session, stop:async () => { stops++; }};
    }},
  };
  for (const change of [{region:'sfo1'}, {driveId:'otro'}, {projectId:'otro'}, {currentSessionId:'sbx_ocupado'}]) {
    metadata = {...drive, ...change};
    await assert.rejects(restaurar(path, sha, drive.name, 'snap_integrado', sdk), /Drive/);
  }
  metadata = drive;
  await assert.rejects(restaurar(path, sha, drive.name, 'snap_anteriorFixture', sdk), /snapshot/);
  assert.equal(creates, 0);
  session.networkPolicy = 'allow-all';
  await assert.rejects(restaurar(path, sha, drive.name, 'snap_integrado', sdk), /aislamiento/);
  assert.equal(stops, 1);
  assert.equal(streams, 0);
  session.networkPolicy = 'deny-all';
  await restaurar(path, sha, drive.name, 'snap_integrado', sdk);
  assert.equal(streams, 1);
  assert.equal(stops, 2);
});
test('la comprobación exige dos sesiones consecutivas para el mismo Drive',async()=>{
  const drive={name:'qa-vacio',region:'iad1'};
  let active=false;
  const sessions=[];
  const nonces=[];
  const sdk={Drive:{get:async()=>drive},Sandbox:{async create(params){
    assert.equal(active,false);
    assert.deepEqual(params.mounts,{'/mnt/corte':drive});
    active=true;
    const sessionId='sbx_'+sessions.length;
    sessions.push(sessionId);
    return {currentSession(){return {sessionId,async runCommand(cmd){nonces.push(cmd.args.at(-1));return {exitCode:0};}};},
      async stop(){active=false;}};
  }}};
  const resultado = await probarPersistencia(drive.name,'snap_qa',sdk);
  assert.deepEqual(resultado.sesiones,sessions);
  assert.equal(resultado.integridad,'ok');
  assert.deepEqual(sessions,['sbx_0','sbx_1']);
  assert.equal(nonces[0],nonces[1]);
  assert.equal(active,false);
});
test('drenar valida identidad, usa la sesión concreta y respeta un cierre fallido',async()=>{
  let stopped=false;
  const box={mounts:{'/mnt/corte':{drive:'drive',mode:'read-write'}},tags:{cutgc:'backend',release:'snap_qa'},
    currentSession:()=>({status:'running',runCommand:async()=>({exitCode:1}),stop:async()=>{stopped=true;}})};
  const sdk={Sandbox:{async get(params){assert.deepEqual(params,{name:'app',resume:false});return box;}}};
  await assert.rejects(drenar('app','otro','snap_qa',sdk),/Verifica/);
  await assert.rejects(drenar('app','drive','snap_qa',sdk),/sin validar/);
  assert.equal(stopped,false);
});
