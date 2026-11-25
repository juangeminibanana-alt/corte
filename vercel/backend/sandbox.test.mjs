import '../pruebas/usar-recursos-sinteticos.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
const { crearEntrada } = await import('./index.mjs');
const { crearSupervisor } = await import('./sandbox.mjs');

function fixture({live = false, existing = false} = {}) {
  const env = {VERCEL_ENV:'production', CUTGC_WEB_ORIGIN:'https://cutgc.example', CUTGC_DRIVE_NAME:'data',
    CUTGC_SANDBOX_NAME:'studio', CUTGC_SANDBOX_SNAPSHOT:'snap_qa', CORTE_SESSION_SECRET:'a'.repeat(40),
    CORTE_ENCRYPTION_KEY:'b'.repeat(40), CORTE_VERCEL_RUNTIME_SECRET:'c'.repeat(40),
    CORTE_OWNER_UID:'owner-demo', CORTE_FIREBASE_WEB_CONFIG:'{"projectId":"qa"}',
    CORTE_FIREBASE_SERVICE_ACCOUNT_JSON:'{"project_id":"qa"}', VERCEL_OIDC_TOKEN:'never-send-this', OTHER_PRIVATE_KEY:'also-do-not-send'};
  const holder = {live, existing, creates:0, starts:0, stdin:null, lookups:0, checks:0};
  const drive = {name:'data', region:'iad1'};
  const session = {sessionId:'sbx_first',status:'running',region:'iad1', routes:[{port:8000}], domain:()=>'https://test-cutgc.vercel.run',
    async runCommand(command) {
      holder.starts++;
      assert.equal(command.detached, true);
      assert.equal(command.stdin, true);
      assert.equal(command.env, undefined);
      assert.ok(!JSON.stringify(command).includes(env.CORTE_VERCEL_RUNTIME_SECRET));
      return {async writeStdin(bytes) { holder.stdin = JSON.parse(bytes); },
              async closeStdin() { if (!holder.failsStartup) holder.live = true; }};
    }};
  const sandbox = { name:'studio', persistent:true, region:'iad1', mounts:{'/mnt/corte':{drive:'data', mode:'read-write'}},
    tags:{cutgc:'backend', release:'snap_qa', host:'cutgc.example'}, expiresAt:new Date(Date.now()+15*60_000),
    currentSession() { return session; }};
  const httpError = status => Object.assign(new Error('SDK error'), {response:{status}});
  const sdk = {Drive:{async get({name}) {
    assert.equal(name,'data');
    if (holder.missingDrive) throw httpError(404);
    return drive;
  }},Sandbox:{
    async get({name, resume}) {
      holder.lookups++;
      assert.equal(name,'studio');
      if (holder.queryFailure) throw httpError(holder.queryFailure);
      if (!holder.existing) throw httpError(404);
      if (resume && holder.resumeFailure) throw httpError(holder.resumeFailure);
      return sandbox;
    },
    async create(options) {
      holder.creates++;
      holder.existing = true;
      assert.deepEqual(options.mounts, {'/mnt/corte':drive});
      assert.deepEqual(options.ports,[8000]);
      assert.deepEqual(options.source,{type:'snapshot',snapshotId:'snap_qa'});
      assert.equal(options.env,undefined);
      if (holder.race) throw httpError(409);
      return sandbox;
    },
  }};
  const fetcher = async (url, opts) => {
    assert.equal(url,'https://test-cutgc.vercel.run/api/health');
    assert.equal(opts.headers['X-Corte-Runtime-Secret'],env.CORTE_VERCEL_RUNTIME_SECRET);
    assert.equal(opts.redirect,'error');
    holder.checks++;
    return Response.json({ok:holder.live,cloud:true},{status:holder.live?200:503});
  };
  const get=crearSupervisor({env,sdk,fetcher,wait:async()=>{}});
  return {get,holder,session,sandbox,env,sdk,fetcher};
}

test('dos peticiones completan el arranque único y obtienen la misma VM',async()=>{
  const {get,holder,session,env}=fixture();
  assert.deepEqual(await Promise.all([get(),get()]),[session,session]);
  assert.equal(holder.creates,1);
  assert.equal(holder.starts,1);
  assert.equal(holder.stdin.CORTE_PUBLIC_URL,env.CUTGC_WEB_ORIGIN);
  assert.equal(holder.stdin.CORTE_VERCEL_DATA_MODE,'existing');
  assert.equal(holder.stdin.CORTE_DATA_DIR,'/mnt/corte');
  assert.equal(holder.stdin.CORTE_ENCRYPTION_KEY,env.CORTE_ENCRYPTION_KEY);
  assert.equal(holder.stdin.VERCEL_OIDC_TOKEN,undefined);
  assert.equal(holder.stdin.OTHER_PRIVATE_KEY,undefined);
  assert.equal(await get(),session);
  assert.equal(holder.starts,1);
});
test('sesión sana existente y carrera de creación no reemplazan al escritor',async()=>{
  for (const existing of [true,false]) {
    const {get,holder,session}=fixture({live:true,existing});
    holder.race=true;
    assert.equal(await get(),session);
    assert.equal(holder.starts,0);
    assert.equal(holder.creates,existing?0:1);
  }
});
test('volumen ausente, snapshot vencido o permiso insuficiente no crean ni borran estado',async()=>{
  for (const scenario of ['missingDrive','expired','forbidden']) {
    const {get,holder}=fixture({existing:true});
    if (scenario==='missingDrive') holder.missingDrive=true;
    if (scenario==='expired') holder.resumeFailure=410;
    if (scenario==='forbidden') holder.queryFailure=403;
    await assert.rejects(get());
    assert.equal(holder.creates,0);
    assert.equal(holder.starts,0);
  }
});
test('un alias, snapshot o volumen equivocado jamás recibe credenciales',async()=>{
  for (const change of [
    c=>{c.env.VERCEL_ENV='preview'}, c=>{c.sandbox.mounts['/mnt/corte'].drive='otra'},
    c=>{c.sandbox.mounts['/mnt/corte'].mode='snapshot'}, c=>{c.sandbox.tags.release='snap_otro'},
    c=>{c.sandbox.tags.host='otro.example'}, c=>{c.session.routes.push({port:999})},
    c=>{c.session.domain=()=>'https://test.vercel.run.other.example'}, c=>{c.session.region='sfo1'},
  ]) {
    const c=fixture({existing:true});
    change(c);
    await assert.rejects(c.get());
    assert.equal(c.holder.starts,0);
    assert.equal(c.holder.checks,0);
  }
});
test('un fallo de disponibilidad puede reintentarse sin inicializar otro volumen',async()=>{
  const {get,holder,session}=fixture({existing:true});
  holder.failsStartup=true;
  await assert.rejects(get(),/no pudo/);
  assert.equal(holder.creates,0);
  holder.failsStartup=false;
  assert.equal(await get(),session);
  assert.equal(holder.creates,0);
});

test('la rotación drena únicamente la VM antigua antes de entregar una nueva petición',async()=>{
  for (const code of [0,1]) {
    const c = fixture({live:true,existing:true});
    c.sandbox.expiresAt = new Date(Date.now()+40_000);
    const commands = [];
    c.session.runCommand = async command => { commands.push(command); return {exitCode:code}; };
    let stopped = false;
    c.session.stop = async () => {
      stopped = true;
      const replacement = {...c.session, sessionId:'sbx_second'};
      c.sandbox.currentSession = () => replacement;
      c.sandbox.expiresAt = new Date(Date.now() + 45*60_000);
    };
    if (code === 0) assert.equal((await c.get()).sessionId, 'sbx_second');
    else await assert.rejects(c.get());
    assert.deepEqual(commands,[{cmd:'./drain.sh',cwd:'/vercel/sandbox/corte-runtime',args:[]}]);
    assert.equal(stopped,code===0);
    assert.equal(c.holder.checks,code === 0 ? 1 : 0);
    assert.equal(c.holder.starts,0);
  }
});

test('ADC usa sólo la referencia explícita del Drive y permite evitar la clave JSON',async()=>{
  const good=fixture();
  delete good.env.CORTE_FIREBASE_SERVICE_ACCOUNT_JSON;
  good.env.GOOGLE_APPLICATION_CREDENTIALS='/mnt/corte/privado/workload.json';
  await good.get();
  assert.equal(good.holder.stdin.GOOGLE_APPLICATION_CREDENTIALS,good.env.GOOGLE_APPLICATION_CREDENTIALS);
  for (const path of ['/tmp/file','/mnt/corte/../etc/key','relative']) {
    const c=fixture();
    delete c.env.CORTE_FIREBASE_SERVICE_ACCOUNT_JSON;
    c.env.GOOGLE_APPLICATION_CREDENTIALS=path;
    await assert.rejects(c.get());
    assert.equal(c.holder.lookups,0);
  }
});

test('un runtime que rechaza el secreto no inicia una segunda copia', async () => {
  const c = fixture({live:true,existing:true});
  const supervisor=crearSupervisor({env:c.env,sdk:c.sdk,fetcher:async()=>new Response(null,{status:403})});
  await assert.rejects(supervisor(),/rechazó/);
  assert.equal(c.holder.starts,0);
});

const qaHost = 'cutgc-estudio-qa123abcd-juangeminibanana-5511.vercel.app';
function modoEnsayo(c) {
  const project = 'prj_proyectoFixture';
  Object.assign(c.env,{CUTGC_ENSAYO_ACCESO:'1',CUTGC_RUNTIME_GOOGLE_WIF:'1',VERCEL:'1',
    VERCEL_PROJECT_ID:project,VERCEL_DEPLOYMENT_ID:'dpl_Sintetico',VERCEL_URL:qaHost,
    CUTGC_SANDBOX_NAME:'cutgc-qa-wif',CUTGC_DRIVE_NAME:'cutgc-qa-posix-20261125',
    CORTE_FIREBASE_PROJECT_ID:'e-book-21589',CORTE_FIREBASE_WEB_CONFIG:'{"projectId":"e-book-21589"}',
    CORTE_IA_VERTEX_PROJECT:'e-book-21589',CUTGC_QA_SESSION_SECRET:'x'.repeat(40),
    CUTGC_QA_ENCRYPTION_KEY:'y'.repeat(45),CUTGC_QA_RUNTIME_SECRET:'z'.repeat(48),
    GOOGLE_APPLICATION_CREDENTIALS:'/mnt/corte/secreto-prod',CORTE_IA_VERTEX_PROJECT_ID:'no-heredar'});
  const drive={name:c.env.CUTGC_DRIVE_NAME,driveId:'drive_ensayoFixture',region:'iad1',projectId:project};
  c.sdk.Drive.get=async({name})=>{ assert.equal(name,drive.name); return drive; };
  Object.assign(c.sandbox,{name:'cutgc-qa-wif',persistent:false,mounts:{'/mnt/corte':{drive:drive.name,mode:'read-write'}}});
  c.sandbox.tags.host=qaHost;
  c.sdk.Sandbox.get=async({name})=>{assert.equal(name,c.sandbox.name);return c.sandbox};
  c.fetcher=async(url,opt)=>{assert.equal(opt.headers['X-Corte-Runtime-Secret'],c.env.CUTGC_QA_RUNTIME_SECRET);
    return Response.json({ok:c.holder.live,cloud:true},{status:c.holder.live?200:503})};
  return drive;
}
test('WIF en ensayo vincula sesión, volumen, hostname y secretos de ensayo antes de iniciar Python',async()=>{
  const c=fixture({existing:true});modoEnsayo(c);
  let renewals=0;
  const get=crearSupervisor({env:c.env,sdk:c.sdk,fetcher:c.fetcher,wait:async()=>{},renovar:async s=>{
    assert.equal(c.holder.starts,0);assert.equal(s,c.session);renewals++;}});
  await get();
  assert.equal(renewals,1);
  assert.equal(c.holder.stdin.CORTE_PUBLIC_URL,'https://'+qaHost);
  assert.equal(c.holder.stdin.CUTGC_RUNTIME_GOOGLE_WIF,'1');
  assert.equal(c.holder.stdin.CUTGC_ENSAYO_ACCESO,'1');
  assert.equal(c.holder.stdin.CORTE_SESSION_SECRET,c.env.CUTGC_QA_SESSION_SECRET);
  assert.equal(c.holder.stdin.CORTE_ENCRYPTION_KEY,c.env.CUTGC_QA_ENCRYPTION_KEY);
  assert.equal(c.holder.stdin.CORTE_VERCEL_RUNTIME_SECRET,c.env.CUTGC_QA_RUNTIME_SECRET);
  for (const key of ['VERCEL_OIDC_TOKEN','GOOGLE_APPLICATION_CREDENTIALS','CORTE_FIREBASE_SERVICE_ACCOUNT_JSON'])
    assert.equal(c.holder.stdin[key],undefined);
});
test('un flag aislado, otro host/proyecto/Drive o una clave QA ausente bloquean el ensayo antes de delegar',async()=>{
  for(const change of [
    c=>{delete c.env.CUTGC_ENSAYO_ACCESO},c=>{c.env.CUTGC_RUNTIME_GOOGLE_WIF='0'},
    c=>{c.env.VERCEL_URL='cutgc-estudio.vercel.app'},c=>{c.env.VERCEL_URL='cutgc-estudio-git-main-juangeminibanana-5511.vercel.app'},
    c=>{c.env.VERCEL_PROJECT_ID='prj_otro'},c=>{c.env.VERCEL_ENV='preview'},c=>{c.env.CUTGC_DRIVE_NAME='cutgc-estudio'},
    c=>{c.env.CUTGC_SANDBOX_NAME='cutgc-estudio'},c=>{c.env.CUTGC_SANDBOX_NAME='cutgc-qa-frio-20261125'},(c,d)=>{d.driveId='drive_ajeno'},
    c=>{c.sandbox.persistent=true},c=>{c.sandbox.tags.host='cutgc-estudio.vercel.app'},
    c=>{delete c.env.CUTGC_QA_ENCRYPTION_KEY},c=>{c.env.CORTE_FIREBASE_WEB_CONFIG='{"projectId":"otro"}'},
  ]){
    const c=fixture({existing:true});const drive=modoEnsayo(c);
    change(c,drive);let renewals=0;
    const get=crearSupervisor({env:c.env,sdk:c.sdk,fetcher:c.fetcher,renovar:async()=>{renewals++}});
    await assert.rejects(get());assert.equal(renewals,0);assert.equal(c.holder.starts,0);
  }
});

test('la entrada del candidato alcanza el backend HTTP simulado con correo, modo individual y sólo las variables de despliegue',async t=>{
  const c=fixture({existing:true});
  modoEnsayo(c);
  // Sin UID, Firebase Admin JSON, ADC ni credenciales de producción heredadas.
  const env = Object.fromEntries([
    'VERCEL','VERCEL_ENV','VERCEL_PROJECT_ID','VERCEL_DEPLOYMENT_ID','VERCEL_URL',
    'CUTGC_ENSAYO_ACCESO','CUTGC_RUNTIME_GOOGLE_WIF','CUTGC_SANDBOX_NAME','CUTGC_DRIVE_NAME',
    'CUTGC_SANDBOX_SNAPSHOT','CUTGC_QA_SESSION_SECRET','CUTGC_QA_ENCRYPTION_KEY','CUTGC_QA_RUNTIME_SECRET',
    'CORTE_FIREBASE_PROJECT_ID','CORTE_IA_VERTEX_PROJECT','CORTE_FIREBASE_WEB_CONFIG',
  ].map(key=>[key,c.env[key]]));
  Object.assign(env,{VERCEL_TARGET_ENV:'production',CORTE_OWNER_EMAIL:'titular@example.invalid',CORTE_MULTI_CREATOR:'0',
    CUTGC_SANDBOX_MINUTES:'45',CUTGC_VERCEL_KEEPALIVE:'0',CUTGC_INVENTARIO_GOOGLE:'0'});
  const events=[];
  const informar=e=>events.push(e);
  const obtenerSesion=crearSupervisor({env, sdk:c.sdk, fetcher:c.fetcher, wait:async()=>{},
    renovar:async()=>{}, informar});
  const backend=createServer((req,res)=>{
    assert.equal(req.url,'/api/health');
    assert.equal(req.headers['x-corte-runtime-secret'],env.CUTGC_QA_RUNTIME_SECRET);
    res.end('salud simulada');
  });
  const gateway=createServer(crearEntrada({env, obtenerSesion, informar,
    conectar:(_url,opts,cb)=>request({host:'127.0.0.1',port:backend.address().port,...opts},cb)}));
  for (const server of [backend,gateway]) {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  }
  const response=await new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:gateway.address().port,path:'/api/health',headers:{host:qaHost}},resolve);
    req.on('error',reject); req.end();
  });
  assert.equal(response.statusCode,200);
  const chunks=[];for await(const chunk of response) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(),'salud simulada');
  assert.equal(c.holder.stdin.CORTE_OWNER_EMAIL,env.CORTE_OWNER_EMAIL);
  assert.equal(c.holder.stdin.CORTE_OWNER_UID,undefined);
  assert.deepEqual(events,[]);
});

test('la entrada y el supervisor sólo registran la subetapa cerrada del primer campo inválido',async()=>{
  const invalid=[
    ['flags',{CUTGC_ENSAYO_ACCESO:'0'}], ['plataforma',{VERCEL:'0'}],
    ['entorno',{VERCEL_TARGET_ENV:'preview'}], ['proyecto',{VERCEL_PROJECT_ID:'prj_otro'}],
    ['despliegue',{VERCEL_DEPLOYMENT_ID:''}], ['origen',{VERCEL_URL:'otro.example.invalid'}],
    ['origen_alias',{VERCEL_URL:'cutgc-estudio.vercel.app'}],
    ['origen_alias',{VERCEL_URL:'cutgc-estudio-git-main-juangeminibanana-5511.vercel.app'}],
    ['sandbox',{CUTGC_SANDBOX_NAME:'fuera'}], ['drive',{CUTGC_DRIVE_NAME:'fuera'}],
    ['proyecto_firebase',{CORTE_FIREBASE_PROJECT_ID:'otro'}], ['proyecto_vertex',{CORTE_IA_VERTEX_PROJECT:'otro'}],
    ['web_firebase',{CORTE_FIREBASE_WEB_CONFIG:'json-privado-invalido'}],
    ['web_firebase',{CORTE_FIREBASE_WEB_CONFIG:'{"projectId":"otro"}'}],
    ['clave_runtime',{CUTGC_QA_RUNTIME_SECRET:'privado'}], ['clave_sesion',{CUTGC_QA_SESSION_SECRET:undefined}],
    ['clave_cifrado',{CUTGC_QA_ENCRYPTION_KEY:'privado'}], ['snapshot',{CUTGC_SANDBOX_SNAPSHOT:'valor-privado'}],
    ['titular',{CORTE_OWNER_UID:undefined,CORTE_OWNER_EMAIL:''}],
    ['titular_multi',{CORTE_OWNER_UID:undefined,CORTE_OWNER_EMAIL:'ensayo@example.invalid',CORTE_MULTI_CREATOR:'1'}],
    ['duracion',{CUTGC_SANDBOX_MINUTES:'4'}], ['duracion',{CUTGC_SANDBOX_MINUTES:'46'}],
  ];
  for (const [razon,change] of invalid) {
    const c=fixture(); modoEnsayo(c);
    const env={...c.env,...change}, events=[];
    const informar=e=>events.push(e);
    const obtenerSesion=crearSupervisor({env,informar,cargarSdk:()=>assert.fail('SDK antes de configuración')});
    const gateway=crearEntrada({env,obtenerSesion,informar});
    let status,body;
    await gateway({url:'/api/health',method:'GET',headers:{host:qaHost}}, {
      setHeader(){},writeHead(code){status=code},end(data){body=JSON.parse(data)},
    });
    assert.equal(status,503,razon);
    assert.ok(['servicio_no_configurado','conexion_no_disponible'].includes(body.error.codigo));
    assert.deepEqual(events,[{fase:'configuracion',razon}],razon);
  }
});

test('un fallo del import del SDK queda separado de configuración y de la respuesta de la API de Vercel',async()=>{
  const c=fixture(); modoEnsayo(c);
  for (const [error,esperado] of [
    [Object.assign(Error('detalle privado'),{razon:'mensaje privado',response:{status:403}}),{razon:'no_clasificado'}],
    [Object.assign(Error('require() of ES Module /privado/node_modules/@workflow/serde/dist/index.js from /secreto/drive.js'),{code:'ERR_REQUIRE_ESM'}),
      {razon:'ERR_REQUIRE_ESM', modulo:'workflow_serde'}],
    [Object.assign(Error("Cannot find module './sandbox-sdk.cjs'\nRequire stack: /privado"),{code:'MODULE_NOT_FOUND'}),
      {razon:'MODULE_NOT_FOUND',modulo:'bundle'}],
    [Object.assign(Error("Cannot find module 'modulo-confidencial'"),{code:'MODULE_NOT_FOUND'}),{razon:'MODULE_NOT_FOUND'}],
    [Object.assign(Error('detalle privado'),{code:'valor-arbitrario'}),{razon:'no_clasificado'}],
    [null,{razon:'exportaciones'}],
  ]) {
    const cargarSdk=()=>{if (error) throw error; return {Drive:{},Sandbox:{}};};
    const events=[];
    const obtener=crearSupervisor({env:c.env,cargarSdk,informar:e=>events.push(e)});
    await assert.rejects(obtener());
    assert.deepEqual(events,[{fase:'cargar_sdk',...esperado}]);
  }
});

test('un fallo de montaje o salud identifica la operación del SDK y sólo el estado HTTP observado',async()=>{
  const fallo = http => Object.assign(Error('contenido privado'),{response:{status:http},json:{error:{message:'privado'}}});
  for (const [operacion,http,preparar] of [
    ['drive_consultar',403,c=>{c.sdk.Drive.get=async()=>{throw fallo(403)};}],
    ['drive_validar',null,(_,drive)=>{drive.driveId='drive_otro';}],
    ['sandbox_consultar',401,c=>{c.sdk.Sandbox.get=async()=>{throw fallo(401)};}],
    ['sandbox_crear',503,c=>{c.sdk.Sandbox.get=async()=>{throw fallo(404)};
      c.sdk.Sandbox.create=async()=>{throw fallo(503)};}],
    ['sandbox_consultar_tras_conflicto',404,c=>{c.sdk.Sandbox.get=async()=>{throw fallo(404)};
      c.sdk.Sandbox.create=async()=>{throw fallo(409)};}],
    ['sandbox_validar_montaje',null,c=>{c.sandbox.mounts['/mnt/corte'].mode='read-only';}],
    ['sandbox_reanudar',409,c=>{c.sdk.Sandbox.get=async ({resume})=>{if(resume) throw fallo(409);return c.sandbox};}],
    ['sesion_validar',null,c=>{c.session.routes=[];}],
    ['salud_consultar',403,c=>{c.fetcher=async()=>new Response(null,{status:403});}],
    ['runtime_arrancar',401,c=>{c.session.runCommand=async()=>{throw fallo(401)};}],
    ['salud_esperar',502,c=>{c.fetcher=async()=>new Response(null,{status:502});}],
  ]) {
    const c=fixture(), drive=modoEnsayo(c), eventos=[];
    preparar(c,drive);
    const obtener=crearSupervisor({env:c.env,sdk:c.sdk,fetcher:c.fetcher,informar:e=>eventos.push(e),renovar:async()=>{},wait:async()=>{}});
    await assert.rejects(obtener());
    const fase=['salud_consultar','runtime_arrancar','salud_esperar'].includes(operacion)?'salud':'montar';
    assert.deepEqual(eventos,[{fase,operacion,...(http&&{http})}]);
  }
});

test('dos Functions en frío comparten una sesión aunque el nombre siga dando 404 después del conflicto',async()=>{
  const c=fixture({live:true});
  const fallo=http=>Object.assign(new Error(),{response:{status:http}});
  const barrera=Promise.withResolvers();
  const esperas=[];
  let primeras=0, intentosCrear=0, aceptadas=0, relecturas=0, reanudaciones=0;
  c.sdk.Sandbox.get=async({name,resume})=>{
    assert.equal(name,'studio');
    if (resume) {reanudaciones++;return c.sandbox;}
    if (primeras<2) {
      if (++primeras===2) barrera.resolve();
      await barrera.promise;
      throw fallo(404);
    }
    if (++relecturas<4) throw fallo(404);
    return c.sandbox;
  };
  c.sdk.Sandbox.create=async({name})=>{
    assert.equal(name,'studio');
    if (++intentosCrear>1) throw fallo(409);
    aceptadas++;
    return c.sandbox;
  };
  const obtener=()=>crearSupervisor({env:c.env,sdk:c.sdk,fetcher:c.fetcher,wait:async ms=>esperas.push(ms)})();
  assert.deepEqual(await Promise.all([obtener(),obtener()]),[c.session,c.session]);
  assert.deepEqual({intentosCrear,aceptadas,relecturas,reanudaciones},{intentosCrear:2,aceptadas:1,relecturas:4,reanudaciones:2});
  assert.deepEqual(esperas,[250,500,1000]);
  assert.equal(c.holder.starts,0);
});

test('tras un 409 la visibilidad tiene límite y cualquier otro estado HTTP termina la espera',async()=>{
  for (const status of [404,403,503]) {
    const c=fixture({live:true}), esperas=[];
    let altas=0, lecturas=0;
    c.sdk.Sandbox.get=async({name,resume})=>{
      assert.equal(name,'studio');assert.equal(resume,false);
      throw Object.assign(new Error(),{response:{status:++lecturas===1?404:status}});
    };
    c.sdk.Sandbox.create=async()=>{altas++;throw Object.assign(new Error(),{response:{status:409}});};
    const obtener=crearSupervisor({env:c.env,sdk:c.sdk,fetcher:c.fetcher,wait:async ms=>esperas.push(ms)});
    await assert.rejects(obtener(),e=>e.response.status===status);
    assert.equal(altas,1);
    assert.equal(lecturas,status===404?7:2);
    assert.deepEqual(esperas,status===404?[250,500,1000,2000,4000]:[]);
    assert.equal(c.holder.starts,0);
  }
});

const snapshotFrio = 'snap_frioFixture';
function ensayoFrio() {
  const c=fixture({existing:true}), drive=modoEnsayo(c);
  const env=c.env;
  Object.assign(env,{CUTGC_ENSAYO_FRIO:'1', CUTGC_RUNTIME_GOOGLE_WIF:'0', CUTGC_SANDBOX_SNAPSHOT:snapshotFrio, CUTGC_SANDBOX_NAME:'cutgc-qa-frio-20261125',
    CORTE_OWNER_EMAIL:'privada@example.invalid', CORTE_FIREBASE_WEB_CONFIG:'contenido privado heredado'});
  for (const key of ['CUTGC_QA_RUNTIME_SECRET','CUTGC_QA_ENCRYPTION_KEY','CUTGC_QA_SESSION_SECRET']) delete env[key];
  Object.assign(c.sandbox.tags,{ensayo_frio:'1',release:snapshotFrio});
  c.sandbox.name='cutgc-qa-frio-20261125';c.sandbox.networkPolicy='deny-all';c.session.networkPolicy='deny-all';c.session.sourceSnapshotId=snapshotFrio;
  const eventos=[], pasos=[];
  const claves={CORTE_VERCEL_RUNTIME_SECRET:'1'.repeat(64), CORTE_ENCRYPTION_KEY:'2'.repeat(64), CORTE_SESSION_SECRET:'3'.repeat(64)};
  const opciones={env,sdk:c.sdk, wait:async()=>{}, informar:e=>eventos.push(e),
    renovar:async()=>assert.fail('El ensayo frío no puede delegar en Google'),
    prepararOverlay:async s=>{assert.equal(s,c.session);pasos.push('overlay');},
    obtenerClavesFrio:async s=>{assert.equal(s,c.session);pasos.push('nonce');return claves;},
    fetcher:async(_url,op)=>{
      assert.equal(op.headers['X-Corte-Runtime-Secret'],claves.CORTE_VERCEL_RUNTIME_SECRET);
      return Response.json({ok:c.holder.live,cloud:true},{status:c.holder.live?200:503});
    }};
  return {c,drive,env,eventos,pasos,claves,opciones};
}

test('sólo la Session sana del ensayo frío proporciona el transporte, sin WIF ni configuración personal',async t=>{
  const {c,env,eventos,pasos,claves,opciones}=ensayoFrio();
  const obtenerSesion=crearSupervisor(opciones);
  let vistas=0,resoluciones=0;
  const backend=createServer((req,res)=>{
    vistas++;
    assert.equal(req.headers['x-corte-runtime-secret'],claves.CORTE_VERCEL_RUNTIME_SECRET);
    assert.ok(['/api/health','/api/cloud/session'].includes(req.url));
    for (const k of ['authorization','cookie','x-corte-client-ip','x-ch-hub','origin','user-agent']) assert.equal(req.headers[k],undefined,k);
    res.writeHead(200,{'content-type':'application/json','set-cookie':'secreto=local','location':'/solo-local'});
    res.end(JSON.stringify({ok:true}));
  });
  const gate=createServer(crearEntrada({env,obtenerSesion:()=>{resoluciones++;return obtenerSesion()},informar:e=>eventos.push(e),
    conectar:(_url,opts,cb)=>request({host:'127.0.0.1',port:backend.address().port,...opts},cb)}));
  for (const servidor of [backend,gate]) {
    servidor.listen(0,'127.0.0.1');await once(servidor,'listening');
    t.after(()=>{servidor.closeAllConnections();return new Promise(done=>servidor.close(done));});
  }
  async function consultar(path,method='GET',host=qaHost,headersExtra={}) {
    const r=await new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:gate.address().port,path,method,headers:{
        host, cookie:'__session=privado; corte_session=privado',authorization:'Bearer privado',
        'x-vercel-forwarded-for':'203.0.113.8','x-corte-runtime-secret':'falsificado','user-agent':'privado',
        'x-ch-hub':'1',origin:'https://otro.example', ...headersExtra}},resolve);
      req.on('error',reject);req.end(headersExtra['content-length']?'x':undefined);
    });
    const partes=[];for await(const parte of r) partes.push(parte);
    return {estado:r.statusCode,headers:r.headers,texto:Buffer.concat(partes).toString()};
  }
  assert.equal((await consultar('/api/health','GET','cutgc-estudio.vercel.app')).estado,421);
  for(const [path,method] of [['/api/health?x=1','GET'],['/api/cloud/config','GET'],['/api/cloud/login','POST'],
    ['/api/cloud/session/','GET'],['/api/health','HEAD'],['/api/vercel/keepalive','GET'],['/api/vercel/transport','GET']]){
    assert.equal((await consultar(path,method)).estado,404);
  }
  assert.equal((await consultar('/api/health','GET',qaHost,{'content-length':'1'})).estado,404);
  assert.equal(resoluciones,0,'Todas las negativas preceden al SDK');
  for(const path of ['/api/health','/api/cloud/session']) {
    const res=await consultar(path);
    assert.equal(res.estado,200);assert.deepEqual(JSON.parse(res.texto),{ok:true});
    assert.equal(res.headers['set-cookie'],undefined);assert.equal(res.headers.location,undefined);
  }
  assert.equal(vistas,2);assert.deepEqual(pasos,['overlay','nonce']);assert.equal(c.holder.starts,1);
  for(const [k,v] of Object.entries(claves)) assert.equal(c.holder.stdin[k],v);
  for(const k of ['CUTGC_ENSAYO_FRIO','CUTGC_ENSAYO_ACCESO','CUTGC_RUNTIME_GOOGLE_WIF']) assert.equal(c.holder.stdin[k],'1',k);
  assert.equal(c.holder.stdin.CORTE_OWNER_UID,'cutgc-ensayo-frio');assert.equal(c.holder.stdin.CORTE_MULTI_CREATOR,'0');
  for(const k of ['CORTE_OWNER_EMAIL','CORTE_FIREBASE_SERVICE_ACCOUNT_JSON','GOOGLE_APPLICATION_CREDENTIALS','VERCEL_OIDC_TOKEN']) {
    assert.equal(c.holder.stdin[k],undefined,k);
  }
  assert.equal(JSON.parse(c.holder.stdin.CORTE_FIREBASE_WEB_CONFIG).authDomain,'ensayo.invalid');
  assert.doesNotMatch(JSON.stringify(eventos),/privada@|privado|1111111111|2222222222|3333333333/);
  assert.ok(eventos.some(e=>e.fase==='control_frio' && e.operacion==='arrancar'));
});

test('el nonce y el overlay son inaccesibles antes de verificar el entorno completo de la VM de frío',async()=>{
  for(const cambiar of [
    x=>x.env.CUTGC_RUNTIME_GOOGLE_WIF='1',x=>x.env.CUTGC_ENSAYO_ACCESO='0',x=>x.env.CUTGC_ENSAYO_FRIO='2',
    x=>x.env.CUTGC_SANDBOX_SNAPSHOT='snap_otra',x=>x.env.CUTGC_SANDBOX_NAME='cutgc-qa-wif',x=>x.env.VERCEL_URL='cutgc-estudio.vercel.app',x=>x.drive.driveId='otro',
    x=>x.c.sandbox.tags.host='cutgc-estudio.vercel.app',x=>delete x.c.sandbox.tags.ensayo_frio,
    x=>x.c.sandbox.mounts['/mnt/corte'].drive='otro',x=>x.c.sandbox.networkPolicy='allow-all',
    x=>x.c.session.sourceSnapshotId='snap_otra', x=>x.c.session.networkPolicy='allow-all',x=>x.c.session.status='stopped',
    x=>x.c.sandbox.expiresAt=new Date(Date.now()+60_000),
  ]){
    const x=ensayoFrio();cambiar(x);
    await assert.rejects(crearSupervisor(x.opciones)());
    assert.deepEqual(x.pasos,[]);assert.equal(x.c.holder.starts,0);
  }
});

test('frío pide deny-all al crear y registra el 409 y las relecturas del mismo nombre',async()=>{
  const {c,opciones,eventos}=ensayoFrio();
  let consultas=0, altas=0;
  c.sdk.Sandbox.get=async({name,resume})=>{
    assert.equal(name,'cutgc-qa-frio-20261125');
    if (!resume && ++consultas<3) throw Object.assign(Error('datos privados'),{response:{status:404}});
    return c.sandbox;
  };
  c.sdk.Sandbox.create=async o=>{
    altas++;
    assert.equal(o.name,'cutgc-qa-frio-20261125');assert.equal(o.networkPolicy,'deny-all');assert.equal(o.tags.ensayo_frio,'1');assert.equal(o.persistent,false);
    assert.equal(o.source.snapshotId,snapshotFrio);
    throw Object.assign(Error('datos privados'),{response:{status:409}});
  };
  assert.equal(await crearSupervisor(opciones)(),c.session);assert.equal(altas,1);
  assert.deepEqual(eventos.filter(e=>e.fase==='control_frio').map(e=>[e.operacion,e.http]),[
    ['lectura_inicial',404],['crear',409],['relectura',404],['relectura',undefined],['reanudar',undefined],['arrancar',undefined]]);
  assert.doesNotMatch(JSON.stringify(eventos),/datos privados|sbx_first/);
});

test('el Drive asignado nunca se crea de nuevo ni cede un nonce a otra sesión u otro host',async()=>{
  for (const caso of ['nombre_ajeno','id_ajeno_sin_nombre','viejo_host','invisible','coincide_sin_nombre']) {
    const {c,drive,opciones,pasos} = ensayoFrio();
    drive.currentSessionId=caso==='id_ajeno_sin_nombre'?'sbx_otra':c.session.sessionId;
    if(caso==='nombre_ajeno') drive.currentSandboxName='cutgc-qa-wif';
    if(caso==='viejo_host') c.sandbox.tags.host='cutgc-estudio-login1234-juangeminibanana-5511.vercel.app';
    let lecturas=0, reanudar=0, altas=0;
    c.sdk.Sandbox.create=async()=>{altas++;throw Error('Un volumen asignado impide crear otra VM');};
    c.sdk.Sandbox.get=async({name,resume})=>{
      assert.equal(name,'cutgc-qa-frio-20261125');
      if (resume) reanudar++; else lecturas++;
      if (caso==='invisible' || (caso==='coincide_sin_nombre' && !resume && lecturas<3)) {
        throw Object.assign(Error('estado del servicio'),{response:{status:404}});
      }
      return c.sandbox;
    };
    const obtener=crearSupervisor(opciones);
    if(caso==='coincide_sin_nombre') {
      assert.equal(await obtener(),c.session);
      assert.equal(lecturas,3);assert.equal(reanudar,1);assert.deepEqual(pasos,['overlay','nonce']);
    } else {
      await assert.rejects(obtener());
      assert.equal(lecturas,caso==='nombre_ajeno'?0:caso==='invisible'?6:1);
      assert.equal(reanudar,0);assert.deepEqual(pasos,[]);assert.equal(c.holder.starts,0);
    }
    assert.equal(altas,0);
  }
});

function produccionWif() {
  const c=fixture();
  const name='cutgc-estudio';
  const origin='https://cutgc-estudio.vercel.app';
  const project='prj_proyectoFixture';
  delete c.env.CORTE_FIREBASE_SERVICE_ACCOUNT_JSON;
  Object.assign(c.env,{
    VERCEL:'1',VERCEL_URL:qaHost,VERCEL_PROJECT_PRODUCTION_URL:new URL(origin).host,VERCEL_DEPLOYMENT_ID:'dpl_Local',
    VERCEL_PROJECT_ID:project,CUTGC_WEB_ORIGIN:origin,CUTGC_SANDBOX_NAME:name,CUTGC_DRIVE_NAME:name,
    CUTGC_WIF_PRODUCCION:'1',CUTGC_RUNTIME_GOOGLE_WIF:'1',CUTGC_SANDBOX_SNAPSHOT:'snap_ProduccionSintetica',
    CORTE_FIREBASE_PROJECT_ID:'e-book-21589',CORTE_IA_VERTEX_PROJECT:'e-book-21589',CORTE_FIREBASE_WEB_CONFIG:'{"projectId":"e-book-21589"}',
    CUTGC_QA_RUNTIME_SECRET:'q'.repeat(64),CUTGC_QA_SESSION_SECRET:'m'.repeat(64),CUTGC_QA_ENCRYPTION_KEY:'n'.repeat(64),
  });
  const drive={name,region:'iad1',projectId:project,driveId:'drive_operativoFixture'};
  Object.assign(c.sandbox,{name,mounts:{'/mnt/corte':{drive:name,mode:'read-write'}},
    tags:{cutgc:'backend',release:c.env.CUTGC_SANDBOX_SNAPSHOT,host:new URL(origin).host,identidad:'wif-runtime'}});
  c.session.sourceSnapshotId=c.env.CUTGC_SANDBOX_SNAPSHOT;
  const http=status=>Object.assign(Error('SDK simulado'),{response:{status}});
  const calls={drive:0,resume:0,create:0,read:0,grant:0};
  c.sdk.Drive.get=async opts=>{assert.deepEqual(opts,{name});calls.drive++;return drive;};
  c.sdk.Sandbox.get=async opts=>{
    assert.equal(opts.name,name);
    if (opts.resume) calls.resume++; else calls.read++;
    if (!c.holder.existing) throw http(404);
    return c.sandbox;
  };
  c.sdk.Sandbox.create=async opts=>{
    assert.equal(opts.name,name);assert.deepEqual(opts.mounts,{'/mnt/corte':drive});
    assert.deepEqual(opts.tags,c.sandbox.tags);assert.equal(opts.persistent,true);
    assert.deepEqual(opts.keepLastSnapshots,{count:1});assert.equal(opts.region,'iad1');
    assert.deepEqual(opts.source,{type:'snapshot',snapshotId:c.env.CUTGC_SANDBOX_SNAPSHOT});
    calls.create++;c.holder.existing=true;return c.sandbox;
  };
  const opciones={env:c.env,sdk:c.sdk,fetcher:c.fetcher,wait:async()=>{},informar:()=>{},
    renovar:async session=>{assert.equal(session,c.session);calls.grant++;}};
  return {c,drive,calls,opciones,http};
}

test('WIF productiva abre el Drive existente, agrupa peticiones y arranca Python con su perfil persistente',async()=>{
  const {c,calls,opciones}=produccionWif();
  const get=crearSupervisor(opciones);
  assert.deepEqual(await Promise.all([get(),get()]),[c.session,c.session]);
  assert.deepEqual(calls,{drive:1,resume:1,create:1,read:1,grant:1});assert.equal(c.holder.starts,1);
  const app=c.holder.stdin;
  assert.equal(app.CORTE_VERCEL_DATA_MODE,'existing');assert.equal(app.CORTE_DATA_DIR,'/mnt/corte');
  assert.equal(app.CUTGC_DRIVE_NAME,'cutgc-estudio');assert.equal(app.CUTGC_SANDBOX_NAME,'cutgc-estudio');
  assert.equal(app.CUTGC_RUNTIME_GOOGLE_WIF,'1');assert.equal(app.CUTGC_WIF_PRODUCCION,'1');
  assert.equal(app.CUTGC_WEB_ORIGIN,c.env.CUTGC_WEB_ORIGIN);assert.equal(app.CORTE_PUBLIC_URL,c.env.CUTGC_WEB_ORIGIN);
  for (const key of ['CORTE_SESSION_SECRET','CORTE_ENCRYPTION_KEY','CORTE_VERCEL_RUNTIME_SECRET'])
    assert.equal(app[key],c.env[key]);
  for (const key of ['CUTGC_ENSAYO_ACCESO','CUTGC_ENSAYO_FRIO','GOOGLE_APPLICATION_CREDENTIALS','VERCEL_OIDC_TOKEN',
    'CORTE_FIREBASE_SERVICE_ACCOUNT_JSON','CORTE_VERTEX_SERVICE_ACCOUNT_JSON','CUTGC_QA_RUNTIME_SECRET','CUTGC_QA_SESSION_SECRET'])
    assert.equal(app[key],undefined);
});

test('WIF productiva rechaza mezclas de configuración antes del SDK y recursos ajenos antes de delegar',async()=>{
  for (const cambio of [
    {CUTGC_WIF_PRODUCCION:'2'}, {CUTGC_RUNTIME_GOOGLE_WIF:'0'}, {CUTGC_ENSAYO_ACCESO:'1'}, {CUTGC_ENSAYO_FRIO:'1'},
    {CUTGC_WEB_ORIGIN:'https://'+qaHost}, {VERCEL_PROJECT_PRODUCTION_URL:'alias.example.invalid'},
    {VERCEL_ENV:'preview'}, {VERCEL_PROJECT_ID:'otro'}, {VERCEL_ORG_ID:'otro'}, {VERCEL_URL:'cutgc-estudio.vercel.app'},
    {CUTGC_SANDBOX_NAME:'cutgc-qa-wif'}, {CUTGC_DRIVE_NAME:'cutgc-qa-posix-20261125'}, {CORTE_VERCEL_DATA_MODE:'new'},
    {CUTGC_SANDBOX_SNAPSHOT:snapshotFrio}, {CUTGC_SANDBOX_SNAPSHOT:'snap_anteriorFixture'},
    {CORTE_FIREBASE_PROJECT_ID:'otro'}, {CORTE_IA_VERTEX_PROJECT:'otro'}, {GOOGLE_CLOUD_PROJECT:'otro'},
    {CORTE_FIREBASE_WEB_CONFIG:'{"projectId":"otro"}'}, {CORTE_FIREBASE_SERVICE_ACCOUNT_JSON:'{}'},
    {CORTE_VERTEX_SERVICE_ACCOUNT_JSON:'{}'}, {GOOGLE_APPLICATION_CREDENTIALS:'/mnt/corte/alternativa'},
    {CORTE_VERCEL_RUNTIME_SECRET:undefined},{CORTE_SESSION_SECRET:undefined},{CORTE_ENCRYPTION_KEY:undefined},
  ]) {
    const {c,calls,opciones}=produccionWif();Object.assign(c.env,cambio);
    await assert.rejects(crearSupervisor(opciones)(),undefined,Object.keys(cambio)[0]);
    assert.equal(calls.drive,0);assert.equal(calls.grant,0);assert.equal(c.holder.starts,0);
  }
  for (const cambio of [
    (c,d)=>{d.driveId='drive_ensayoFixture';},(c,d)=>{d.projectId='otro';},(c,d)=>{d.region='sfo1';},
    c=>{delete c.sandbox.tags.identidad;},c=>{c.sandbox.tags.host=qaHost;},c=>{c.sandbox.persistent=false;},
    c=>{c.sandbox.mounts['/mnt/corte'].mode='read-only';},c=>{c.session.status='stopping';},
    c=>{c.session.sourceSnapshotId='snap_otra';},
  ]) {
    const {c,drive,calls,opciones}=produccionWif();c.holder.existing=true;cambio(c,drive);
    await assert.rejects(crearSupervisor(opciones)());assert.equal(calls.create,0);
    assert.equal(calls.grant,0);assert.equal(c.holder.starts,0);assert.equal(c.holder.checks,0);
  }
});

test('producción relee el nombre asignado sin alta y verifica el titular incluso si cambia durante resume',async()=>{
  for (const modo of ['asignado','solo_id','ajeno','no_visible','cambia']) {
    const {c,drive,calls,opciones,http}=produccionWif();c.holder.existing=true;
    if(modo!=='solo_id') drive.currentSandboxName=modo==='ajeno'?'cutgc-qa-wif':drive.name;
    drive.currentSessionId=c.session.sessionId;
    const get=c.sdk.Sandbox.get;
    c.sdk.Sandbox.get=async opts=>{
      if(!opts.resume && (modo==='no_visible' || calls.read<2)){calls.read++;throw http(404);}
      const box=await get(opts);
      if(modo==='cambia' && opts.resume) return {...box,currentSession:()=>({...c.session,sessionId:'sbx_otro'})};
      return box;
    };
    const resolver=crearSupervisor(opciones);
    if(['asignado','solo_id'].includes(modo)) {
      assert.equal(await resolver(),c.session);assert.equal(calls.read,3);assert.equal(calls.grant,1);
    } else {
      await assert.rejects(resolver());assert.equal(calls.read,modo==='ajeno'?0:modo==='no_visible'?6:3);
      assert.equal(calls.grant,0);assert.equal(c.holder.starts,0);
    }
    assert.equal(calls.create,0);
  }
});

test('una delegación fallida bloquea incluso el backend existente y permite reintento sobre la misma VM',async()=>{
  const {c,calls,opciones}=produccionWif();c.holder.existing=true;c.holder.live=true;
  c.sandbox.currentSnapshotId='snap_RotacionDeEstaVM';c.session.sourceSnapshotId=c.sandbox.currentSnapshotId;
  let fallo=true;
  opciones.renovar=async()=>{calls.grant++;if(fallo)throw Error('Delegación sintética no disponible');};
  const get=crearSupervisor(opciones);
  const responses=await Promise.allSettled([get(),get()]);assert.ok(responses.every(r=>r.status==='rejected'));
  assert.equal(calls.grant,1);assert.equal(c.holder.checks,0);assert.equal(c.holder.starts,0);
  fallo=false;assert.equal(await get(),c.session);assert.equal(calls.grant,2);assert.equal(c.holder.checks,1);assert.equal(calls.create,0);
});
