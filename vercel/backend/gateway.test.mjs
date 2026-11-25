import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { crearGateway } from './gateway.mjs';

async function escuchar(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

async function montaje(t, backend, extra = {}) {
  const origen = await escuchar(t, backend);
  const env = {VERCEL: '1', VERCEL_ENV:'production', CUTGC_WEB_ORIGIN:'https://estudio.example',
    CORTE_VERCEL_RUNTIME_SECRET:'x'.repeat(48), CRON_SECRET:'y'.repeat(40), ...extra};
  let sesiones = 0;
  const gateway = crearGateway({
    env, obtenerSesion: async () => { sesiones++; return {domain:()=>'https://sandbox-verificado.example'}; },
    conectar: (_url, opciones, cb) => httpRequest(origen, opciones, cb),
  });
  const url = await escuchar(t, gateway);
  // Node fetch normaliza Host. Este cliente reproduce el Host externo de la Function.
  async function peticion(path, options = {}) {
    const response = await new Promise((resolve, reject) => {
      const req = httpRequest(new URL(path, url), {method:options.method || 'GET',
        headers:{host:'estudio.example', ...options.headers}}, resolve);
      req.on('error', reject);
      req.end(options.body);
    });
    const partes = [];
    for await (const bytes of response) partes.push(bytes);
    return {status:response.statusCode, headers:response.headers, body:Buffer.concat(partes)};
  }
  return {peticion, sesiones:()=>sesiones};
}

test('pasa la ruta codificada, query repetida, cabeceras de alcance y cookies de la aplicación', async t => {
  let visto;
  const m = await montaje(t, (req,res) => {
    visto = {ruta:req.url, headers:req.headers};
    res.setHeader('set-cookie', ['__session=a; Secure; HttpOnly', 'corte_session=b; Secure; HttpOnly']);
    res.setHeader('location','/api/cloud/session');
    res.writeHead(307); res.end();
  });
  const r = await m.peticion('/api/tiendas/a%2Fb?q=a%2Bb&q=c', {headers:{
    cookie:'__session=uno; _vercel_jwt=privado; corte_session=dos',
    'x-corte-runtime-secret':'externo', 'x-forwarded-host':'otro',
    'x-corte-expected-creator':'abc', 'x-vercel-forwarded-for':'203.0.113.4',
  }});
  assert.equal(visto.ruta, '/api/tiendas/a%2Fb?q=a%2Bb&q=c');
  assert.equal(visto.headers.cookie, '__session=uno; corte_session=dos');
  assert.equal(visto.headers['x-corte-runtime-secret'], 'x'.repeat(48));
  assert.equal(visto.headers['x-corte-client-ip'],'203.0.113.4');
  assert.equal(visto.headers['x-forwarded-host'], undefined);
  assert.equal(visto.headers['x-corte-expected-creator'], 'abc');
  assert.equal(r.status,307); assert.equal(r.headers['set-cookie'].length,2);
  assert.equal(r.headers.location,'/api/cloud/session');
  assert.equal(r.headers['cache-control'],'private, no-store');
});

test('no abre el Sandbox con alias, preview, transporte/cron sin credencial o rutas internas', async t => {
  const m = await montaje(t, () => assert.fail());
  assert.equal((await m.peticion('/api/cloud/session',{headers:{host:'preview.example'}})).status,421);
  assert.equal((await m.peticion('/api/vercel/transport')).status,403);
  assert.equal((await m.peticion('/api/vercel/keepalive')).status,401);
  assert.equal((await m.peticion('/api/cutgc')).status,404);
  assert.equal(m.sesiones(),0);
  const p = await montaje(t, () => assert.fail(), {VERCEL_ENV:'preview'});
  assert.equal((await p.peticion('/api/cloud/session')).status,503);
  assert.equal(p.sesiones(),0);
});

test('keepalive comprueba Flask y el endpoint privado sólo entrega el origen verificado al middleware', async t => {
  const m = await montaje(t, (req,res) => {
    assert.equal(req.url,'/api/health');
    assert.equal(req.headers.authorization,undefined);
    res.writeHead(200); res.end('{"ok":true}');
  });
  assert.equal((await m.peticion('/api/vercel/keepalive',{headers:{authorization:'Bearer '+'y'.repeat(40)}})).status,200);
  const r = await m.peticion('/api/vercel/transport',{headers:{'x-corte-runtime-secret':'x'.repeat(48)}});
  assert.deepEqual(JSON.parse(r.body), {origin:'https://sandbox-verificado.example'});
});

test('un fallo tras enviar una mutación no la vuelve a ejecutar', async t => {
  let operaciones = 0;
  const m = await montaje(t, (req) => {operaciones++; req.socket.destroy();});
  assert.equal((await m.peticion('/api/publicaciones',{method:'POST',body:'{}'})).status,502);
  assert.equal(operaciones,1);
});

test('el transporte HTTP sin transcodificación conserva 10 MiB y rangos', async t => {
  const bytes = Buffer.alloc(10*1024*1024, 0xab);
  const sha = x => createHash('sha256').update(x).digest('hex');
  const m = await montaje(t, async (req,res) => {
    const hash = createHash('sha256');
    for await (const trozo of req) hash.update(trozo);
    assert.equal(hash.digest('hex'),sha(bytes));
    assert.equal(req.headers.range,'bytes=16-31');
    res.writeHead(206, {'content-range':'bytes 16-31/32', 'content-type':'application/octet-stream'});
    res.end(bytes.subarray(16,32));
  });
  const r = await m.peticion('/api/prueba',{method:'PUT',body:bytes,headers:{range:'bytes=16-31'}});
  assert.equal(r.status,206); assert.equal(r.headers['content-range'],'bytes 16-31/32');
  assert.deepEqual(r.body,bytes.subarray(16,32));
});

test('el ensayo web sólo abre sus cinco rutas y descarta el encabezado OIDC del navegador',async t=>{
  const m=await montaje(t,(req,res)=>{
    assert.equal(req.headers['x-vercel-oidc-token'],undefined);
    res.writeHead(200);res.end('{}');
  },{CUTGC_ENSAYO_ACCESO:'1'});
  for (const path of ['/api/cloud/import','/api/events','/api/plan','/api/vercel/keepalive','/api/vercel/transport','/api/native/auth/start']) {
    assert.equal((await m.peticion(path)).status,404);
  }
  assert.equal((await m.peticion('/api/cloud/login')).status,404);
  assert.equal(m.sesiones(),0);
  for(const path of ['/api/health','/api/cloud/config','/api/cloud/session']){
    assert.equal((await m.peticion(path,{headers:{'x-vercel-oidc-token':'datos-del-cliente'}})).status,200);
  }
  for(const path of ['/api/cloud/login','/api/cloud/logout']){
    assert.equal((await m.peticion(path,{method:'POST'})).status,200);
  }
});
