import '../pruebas/usar-recursos-sinteticos.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { ejecutarInventarioDeBuild } = await import('./inventario-google.mjs');

const now = Date.parse('2026-01-05T00:00:00Z');
const tokenVence = new Date(now + 300_000).toISOString();
const idProyecto = 'prj_proyectoFixture';
const scopeCompute = 'https://www.googleapis.com/auth/compute.readonly';
const scopeGoogle = 'https://www.googleapis.com/auth/cloud-platform';
const jwt = (cambios = {}) => [
  {alg: 'RS256', typ: 'JWT'},
  {iss: 'https://oidc.vercel.com/juangeminibanana-5511', aud: 'https://vercel.com/juangeminibanana-5511',
    owner_id: 'team_equipoFixture', project_id: idProyecto, environment: 'production',
    sub: 'owner:juangeminibanana-5511:project:cutgc-estudio:environment:production',
    iat: now / 1000 - 10, exp: now / 1000 + 300, ...cambios}, 'firma-sintetica',
].map(d => Buffer.from(JSON.stringify(d)).toString('base64url')).join('.');
const env = {VERCEL: '1', CI: '1', VERCEL_ENV: 'production', VERCEL_PROJECT_ID: idProyecto,
  VERCEL_DEPLOYMENT_ID: 'dpl_Prueba01', CUTGC_INVENTARIO_GOOGLE: '1', VERCEL_OIDC_TOKEN: jwt()};

function respuestas() {
  return [
    {access_token: 'sts-interno', token_type: 'Bearer'},
    {accessToken: 'temporal-compute', expireTime: tokenVence}, {accessToken: 'temporal-secreto', expireTime: tokenVence},
    {name: 'corte', status: 'RUNNING', metadata: {otro: 'campo-personal'}},
    {name: 'corte-data', status: 'READY', sizeGb: '42'},
    ...['corte-session-secret', 'corte-encryption-key'].map(name => ({
      name: `projects/1026985150312/secrets/${name}`, createTime: '2025-11-15T10:23:45Z', valor: 'campo-personal',
    })),
  ];
}

function simulacion(mensajes = respuestas(), entorno = env) {
  const peticiones = [], lineas = [];
  const ejecutar = () => ejecutarInventarioDeBuild({entorno, reloj: () => now, informar: l => lineas.push(l),
    fetchImpl: async (url, op) => {
      peticiones.push({url, op});
      const respuesta = mensajes[peticiones.length - 1];
      if (respuesta instanceof Error) throw respuesta;
      return respuesta instanceof Response ? respuesta : Response.json(respuesta);
    }});
  return {peticiones, lineas, ejecutar};
}

test('sin opt-in, no hay consulta, log ni lectura del JWT', async () => {
  const p = simulacion([], {CUTGC_INVENTARIO_GOOGLE: '0', get VERCEL_OIDC_TOKEN() { assert.fail('acceso'); }});
  assert.equal(await p.ejecutar(), null);
  assert.deepEqual(p.peticiones, []);
  assert.deepEqual(p.lineas, []);
});

test('descarta local, preview, otra cuenta, caducidad y audiencia antes de contactar a Google', async () => {
  const cambios = [{CI: ''}, {VERCEL: ''}, {VERCEL_ENV: 'preview'}, {VERCEL_DEPLOYMENT_ID: ''},
    {VERCEL_PROJECT_ID: 'otro'}, {VERCEL_OIDC_TOKEN: 'no-es-aqui'},
    ...[{iss: 'falso'}, {aud: ['cualquiera']}, {sub: 'owner:otro'}, {owner_id: 'otro'}, {project_id: 'otro'},
      {environment: 'development'}, {exp: now / 1000}, {nbf: now / 1000 + 999}].map(c => ({VERCEL_OIDC_TOKEN: jwt(c)}))];
  for (const cambio of cambios) {
    const p = simulacion([], {...env, ...cambio});
    await assert.rejects(p.ejecutar, /compilación|OIDC/);
    assert.equal(p.peticiones.length, 0);
  }
});

test('STS, dos tokens de 300 s y cuatro lecturas exactas emiten sólo metadatos permitidos', async () => {
  const p = simulacion();
  const salida = await p.ejecutar();
  assert.equal(p.peticiones.length, 7);
  assert.equal(p.peticiones[0].url, 'https://sts.googleapis.com/v1/token');
  const sts = JSON.parse(p.peticiones[0].op.body);
  assert.equal(sts.subjectToken, env.VERCEL_OIDC_TOKEN);
  assert.equal(sts.subjectTokenType, 'urn:ietf:params:oauth:token-type:jwt');
  assert.equal(sts.audience, '//iam.googleapis.com/projects/1026985150312/locations/global/workloadIdentityPools/cutgc-vercel-lectura/providers/cutgc-produccion');
  assert.equal(p.peticiones[0].op.headers.Authorization, undefined);
  for (const [i, scope] of [scopeCompute, scopeGoogle].entries()) {
    const {url, op} = p.peticiones[i + 1];
    assert.equal(url, 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/cutgc-vercel-lectura@e-book-21589.iam.gserviceaccount.com:generateAccessToken');
    assert.equal(op.headers.Authorization, 'Bearer sts-interno');
    assert.deepEqual(JSON.parse(op.body), {scope: [scope], lifetime: '300s'});
  }
  for (const {op} of p.peticiones) {
    assert.equal(op.redirect, 'error');
    assert.equal(op.cache, 'no-store');
    assert.ok(op.signal instanceof AbortSignal);
  }
  assert.deepEqual(p.peticiones.slice(3).map(p => [p.op.method, p.op.headers.Authorization, p.url]), [
    ['GET', 'Bearer temporal-compute', 'https://compute.googleapis.com/compute/v1/projects/e-book-21589/zones/us-central1-a/instances/corte?fields=name,status'],
    ['GET', 'Bearer temporal-compute', 'https://compute.googleapis.com/compute/v1/projects/e-book-21589/zones/us-central1-a/disks/corte-data?fields=name,status,sizeGb'],
    ...['corte-session-secret', 'corte-encryption-key'].map(n => ['GET', 'Bearer temporal-secreto', `https://secretmanager.googleapis.com/v1/projects/e-book-21589/secrets/${n}?fields=name,createTime`]),
  ]);
  assert.deepEqual(salida.disco, {estado: 'READY', capacidadGb: 42});
  assert.deepEqual(salida.vm, {estado: 'RUNNING'});
  assert.deepEqual(salida['corte-session-secret'], {estado: 'existe', creado: '2025-11-15T10:23:45.000Z'});
  assert.equal(p.lineas.length, 1);
  for (const texto of ['sts-interno', 'campo-personal', 'temporal-compute', 'temporal-secreto', env.VERCEL_OIDC_TOKEN]) {
    assert.ok(!p.lineas[0].includes(texto));
  }
});

test('403 y 404 se distinguen por recurso sin copiar el cuerpo de Google', async () => {
  const data = respuestas();
  data[3] = new Response('credencial-falsa', {status: 404});
  data[5] = new Response('correo@ejemplo.test', {status: 403});
  const p = simulacion(data);
  const r = await p.ejecutar();
  assert.equal(r.vm.http, 404);
  assert.equal(r['corte-session-secret'].http, 403);
  assert.equal(p.peticiones.length, 7);
  assert.doesNotMatch(p.lineas[0], /credencial-falsa|correo@/);
});

test('errores, redirects, respuestas inválidas y tokens demasiado largos se omiten en el diagnóstico', async () => {
  const casos = [[0, new Response('privado-falso', {status: 403})], [0, new Response('privado-falso', {status: 302})],
    [0, new Error('privado-falso')], [0, new Response('<token>privado-falso')], [0, {token_type:'Bearer', access_token:'X'.repeat(32 * 1024)}],
    [1, {accessToken:'privado-falso', expireTime: new Date(now + 900_000).toISOString()}], [4, {name:'otro', status:'READY',sizeGb:'5'}],
    [5, {name:'projects/ajeno/secrets/otro', createTime:'privado-falso'}]];
  for (const [index, valor] of casos) {
    const data = respuestas(); data[index] = valor;
    const p = simulacion(data);
    await assert.rejects(p.ejecutar, err => !err.message.includes('privado-falso') && !err.message.includes(env.VERCEL_OIDC_TOKEN));
    assert.equal(p.peticiones.length, index + 1);
    assert.deepEqual(p.lineas, []);
  }
});

test('un fallo STS identifica el código conocido sin divulgar la descripción de Google', async () => {
  for (const codigo of ['invalid_target', 'valor-privado']) {
    const data = respuestas();
    data[0] = Response.json({error:codigo, error_description:'detalle-privado'}, {status:400});
    const p = simulacion(data);
    await assert.rejects(p.ejecutar, err => err.message.includes('HTTP 400') &&
      err.message.includes('invalid_target') === (codigo === 'invalid_target') && !err.message.includes('privado'));
    assert.equal(p.peticiones.length,1);
  }
});
