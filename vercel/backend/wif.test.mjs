import '../pruebas/usar-recursos-sinteticos.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
const {crearRenovacion, esDriveProduccion, esSnapshotProduccion} = await import('./wif.mjs');

function ensayo() {
  const env={time:1_800_000_000_000};
  const epoch=()=>Math.floor(env.time/1000);
  const identity = () => ({
    owner_id: env.badTeam ? 'otro' : 'team_equipoFixture',
    project_id: env.badProject ? 'otro' : 'prj_proyectoFixture',
  });
  const oidc = () => 'cabecera.' + Buffer.from(JSON.stringify(identity())).toString('base64url') + '.firma';
  const sts='canje-temporal-interno';
  const delegated='google-access-exclusivo';
  const account='cutgc-vercel-runtime@e-book-21589.iam.gserviceaccount.com';
  const requests=[], records=[], events=[];
  const verify=async (s,opts)=>{
    assert.equal(s,oidc());assert.deepEqual(opts.algorithms,['RS256']);
    assert.deepEqual([opts.environment,opts.projectId,opts.ownerId,opts.issuer,opts.audience,opts.subject],[
      'production','prj_proyectoFixture','team_equipoFixture',
      'https://oidc.vercel.com/juangeminibanana-5511','https://vercel.com/juangeminibanana-5511',
      'owner:juangeminibanana-5511:project:cutgc-estudio:environment:production']);
    if (env.badSignature) throw Error('motivo-privado');
    return {payload:{aud:opts.audience,iat:epoch()-5,exp:epoch()+(env.old?20:7000)}};
  };
  const fetcher=async (url,op)=>{
    const body=JSON.parse(op.body);
    requests.push(url);
    assert.equal(op.method,'POST');assert.equal(op.redirect,'error');assert.equal(op.cache,'no-store');
    assert.ok(op.signal instanceof AbortSignal);
    if (url==='https://sts.googleapis.com/v1/token') {
      assert.equal(op.headers.authorization,undefined);
      assert.equal(body.subjectToken,oidc());assert.equal(body.subjectTokenType,'urn:ietf:params:oauth:token-type:jwt');
      assert.equal(body.audience,'//iam.googleapis.com/projects/1026985150312/locations/global/workloadIdentityPools/cutgc-vercel-lectura/providers/cutgc-produccion');
      return Response.json({access_token:sts,token_type:'Bearer'});
    }
    assert.equal(url,'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+account+':generateAccessToken');
    assert.equal(op.headers.authorization,'Bearer '+sts);
    assert.deepEqual(body,{scope:['https://www.googleapis.com/auth/cloud-platform','https://www.googleapis.com/auth/userinfo.email'],lifetime:'600s'});
    if (env.denied) return Response.json({error:{message:'motivo-privado',status:'PERMISSION_DENIED',
      details:[{'@type':'type.googleapis.com/google.rpc.ErrorInfo',reason:'IAM_PERMISSION_DENIED'}]}},{status:403});
    return Response.json({accessToken:delegated+':'+epoch(),expireTime:new Date(env.time+(env.long?1200:600)*1000).toISOString()});
  };
  const session={sessionId:'sbx_qa',async runCommand(c){
    assert.equal(c.env,undefined);assert.equal(c.cmd,'./.venv/bin/python');
    assert.deepEqual(c.args,['-m','cloud.vercel_runtime.publicar_acceso']);
    assert.equal(c.cwd,'/vercel/sandbox/corte-runtime');
    const chunks=[];for await(const chunk of c.stdin) chunks.push(chunk);
    const obj=JSON.parse(Buffer.concat(chunks));
    assert.deepEqual(Object.keys(obj).sort(),['expiry','service_account','token']);
    assert.equal(obj.service_account,account);assert.equal(obj.token,delegated+':'+epoch());
    const text=JSON.stringify(obj);assert.ok(!text.includes(oidc())&&!text.includes(sts));
    records.push(obj);
    return {exitCode:0,stdout: async()=>env.invalidReply?'OK':String(Math.floor(Date.parse(obj.expiry)/1000))};
  }};
  const run=crearRenovacion({readOidc:oidc,verify,fetcher,now:()=>env.time,informar:e=>events.push(e)});
  return {env,session,run,requests,records,events};
}

test('la identidad de Vercel y STS se quedan en la Function; renueva antes de 5 minutos y cuando cambia la VM',async()=>{
  const c=ensayo();
  await c.run(c.session);
  c.env.time+=299_000;await c.run(c.session);assert.equal(c.requests.length,2);
  c.env.time+=1000;await c.run(c.session);assert.equal(c.requests.length,4);
  assert.ok(c.records[1].expiry>c.records[0].expiry);
  await c.run({...c.session,sessionId:'sbx_nueva'});assert.equal(c.requests.length,6);
  assert.deepEqual(c.events.map(e=>e.fase),Array(3).fill('delegacion_confirmada'));
  assert.doesNotMatch(JSON.stringify(c.events),/cabecera|canje-temporal|google-access/);
});

test('firma, agotamiento, rechazo de IAM, vencimiento anómalo y acuse inválido fallan sin filtrar el cuerpo',async()=>{
  for(const [flag,stage,queries,installed] of [
    ['badTeam','firma_claims',0,0],['badProject','firma_claims',0,0],['badSignature','firma_claims',0,0],['old','firma_claims',0,0],['denied','impersonacion',2,0],
    ['long','impersonacion',2,0],['invalidReply','instalar',2,1]]){
    const c=ensayo();c.env[flag]=true;
    await assert.rejects(c.run(c.session),/No se pudo confirmar/);
    assert.equal(c.requests.length,queries);assert.equal(c.records.length,installed);
    assert.equal(c.events[0].fase,stage);
    if(flag==='denied')assert.deepEqual(c.events[0],{fase:'impersonacion',http:403,razon:'IAM_PERMISSION_DENIED'});
    assert.doesNotMatch(JSON.stringify(c.events),/motivo-privado|google-access|canje-temporal|cabecera/);
    c.env[flag]=false;await c.run(c.session);
    assert.equal(c.events.at(-1).fase,'delegacion_confirmada');
  }
});

test('las llamadas simultáneas a una delegación comparten un canje y la siguiente llamada recupera un fallo',async()=>{
  const c=ensayo();
  await assert.rejects(c.run({...c.session,sessionId:''}));assert.equal(c.requests.length,0);
  c.env.denied=true;
  assert.deepEqual((await Promise.allSettled([c.run(c.session),c.run(c.session)])).map(r=>r.status),['rejected','rejected']);
  assert.equal(c.requests.length,2);assert.equal(c.records.length,0);
  c.env.denied=false;
  await Promise.all([c.run(c.session),c.run(c.session)]);
  assert.equal(c.requests.length,4);assert.equal(c.records.length,1);
  c.env.time+=300_001;
  await Promise.all([c.run(c.session),c.run(c.session)]);
  assert.equal(c.requests.length,6);assert.equal(c.records.length,2);
  assert.ok(c.records[1].expiry>c.records[0].expiry);
});

test('la restauración y el supervisor reconocen el mismo Drive y sólo identificadores de snapshot admitidos',()=>{
  const drive={name:'cutgc-estudio',region:'iad1',projectId:'prj_proyectoFixture',
    driveId:'drive_operativoFixture'};
  assert.equal(esDriveProduccion(drive),true);
  for(const key of Object.keys(drive)) assert.equal(esDriveProduccion({...drive,[key]:'otro'}),false,key);
  assert.equal(esDriveProduccion(null),false);assert.equal(esSnapshotProduccion('snap_RuntimeNuevo'),true);
  for(const invalid of [undefined,null,'','snap_','../snap_local','snap_X/Y','snap_anteriorFixture','snap_frioFixture'])
    assert.equal(esSnapshotProduccion(invalid),false);
});
