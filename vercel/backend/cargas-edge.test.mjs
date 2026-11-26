import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {dirigirCarga} from './cargas-edge.mjs';

const host = 'https://estudio.cutgc.example';
const sandbox = 'https://sb-8000-gestor.vercel.run';
const env = {CUTGC_WEB_ORIGIN:host, VERCEL_ENV:'production', CORTE_VERCEL_RUNTIME_SECRET:'s'.repeat(48)};
const parte = '/api/publicaciones/shop/archivo/' + 'ab'.repeat(20) + '/partes/1';
const resolver = () => Response.json({origin:sandbox});
const imposible = () => { assert.fail('No se debía consultar al gestor.'); };
const enviado = (r, k) => r.headers.get('x-middleware-request-' + k);
const crear = (ruta, method = 'POST', headers = {}) => new Request(host + ruta, {method, headers});

test('las cargas conservan método, ruta, query y longitud sin enviar el cuerpo al control', async () => {
  for (const [ruta, method] of [
    ['/api/cloud/import','POST'], ['/api/ia/codex/completar','POST'], ['/api/ia/codex/importar','POST'],
    ['/api/publicaciones/shop/archivo','POST'], [parte,'PUT'],
    ['/api/comunidad/comentarios/hilos/.eJ0.prueba/mensajes/foto', 'POST'],
  ]) {
    const peticion = crear(ruta + '?r=a%2Fb&r=2', method, {'content-length':'5222222',
      cookie:'__session=autenticada; _vercel_jwt=privado; corte_session=segura; otro=x',
      authorization:'Bearer sintetico', 'x-ch-hub':'1', origin:host, 'x-corte-expected-creator':'mi-espacio',
      'x-corte-cache-scope':'cuenta', 'content-type':'multipart/form-data; boundary=frontera',
      'x-forwarded-host':'externo.example', 'x-corte-runtime-secret':'invalido', 'x-real-ip':'192.0.2.2',
      'x-corte-client-ip':'192.0.2.6', 'x-vercel-forwarded-for':'2001:db8::42',
      'x-middleware-request-authorization':'inyectada'});
    Object.defineProperty(peticion, 'body', {get:() => assert.fail('El middleware leyó el cuerpo omitido.')});
    let consultas = 0;
    const r = await dirigirCarga(peticion, env, async (url, init) => {
      consultas++;
      assert.equal(url, host + '/api/vercel/transport');
      assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error');
      assert.equal(init.body, undefined); assert.equal(init.cache, 'no-store');
      assert.deepEqual(init.headers, {accept:'application/json', 'x-corte-runtime-secret':env.CORTE_VERCEL_RUNTIME_SECRET});
      return resolver();
    });
    assert.equal(consultas,1); assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-middleware-rewrite'), sandbox + ruta + '?r=a%2Fb&r=2');
    assert.equal(r.headers.get('location'),null); assert.equal(r.body,null);
    assert.equal(enviado(r,'authorization'),'Bearer sintetico');
    assert.equal(enviado(r,'cookie'),'__session=autenticada; corte_session=segura');
    assert.equal(enviado(r,'content-type'),'multipart/form-data; boundary=frontera');
    assert.equal(enviado(r,'content-length'),'5222222');
    assert.equal(enviado(r,'origin'),host);
    assert.equal(enviado(r,'x-corte-expected-creator'),'mi-espacio');
    assert.equal(enviado(r,'x-corte-cache-scope'),'cuenta');
    assert.equal(enviado(r,'x-corte-client-ip'),'2001:db8::42');
    assert.equal(enviado(r,'x-corte-runtime-secret'),env.CORTE_VERCEL_RUNTIME_SECRET);
    assert.deepEqual(new Set(r.headers.get('x-middleware-override-headers').split(',')),
      new Set(['authorization','content-length','content-type','cookie','origin','x-ch-hub','x-corte-cache-scope',
        'x-corte-client-ip','x-corte-expected-creator','x-corte-runtime-secret']));
    assert.equal(r.headers.get('cache-control'),'private, no-store');
  }
});

test('el flujo original de más de 4.5 MiB continúa intacto para el enrutador tras la decisión Edge', async () => {
  const original = Buffer.alloc(6 * 1024 * 1024 + 77, 'carga de prueba');
  const peticion = new Request(host + parte, {method:'PUT', body:original, headers:{'content-type':'application/octet-stream'}});
  const r = await dirigirCarga(peticion, env, resolver);
  assert.equal(peticion.bodyUsed, false);
  assert.equal(r.headers.get('x-middleware-rewrite'), sandbox + parte);
  const digest = b => createHash('sha256').update(b).digest('hex');
  assert.equal(digest(Buffer.from(await peticion.arrayBuffer())), digest(original));
});

test('la ruta física, otros métodos y rutas pequeñas nunca resuelven ni entregan credenciales', async () => {
  for (const [ruta, metodo] of [['/cutgc-upload','POST'], ['/api/vercel/transport','GET'],
    ['/api/cloud/import/','POST'], ['/api/cloud/import','GET'], [parte,'POST'], [parte + '/otro','PUT'],
    ['/api/publicaciones/shop/archivo/iniciar','POST'], ['/api/ia/codex/importar','PATCH']]) {
    const r = await dirigirCarga(crear(ruta, metodo), env, imposible);
    assert.equal(r.status,404); assert.equal(r.headers.get('x-middleware-rewrite'),null);
    assert.equal(enviado(r,'x-corte-runtime-secret'),null);
  }
});

test('las vistas previas, los alias y las configuraciones inválidas se cierran antes de resolver el destino', async () => {
  for (const [cliente, hostCabecera, configuracion, estado] of [
    ['https://otro.example',null,{},421], [host,'otro.example',{},421], [host,null,{VERCEL_ENV:'preview'},503],
    [host,null,{CUTGC_WEB_ORIGIN:host + '/ruta'},503], [host,null,{CUTGC_WEB_ORIGIN:'https://app-git-rama-grupo.vercel.app'},503],
    [host,null,{CUTGC_WEB_ORIGIN:'https://alias.tmp.now'},503], [host,null,{CORTE_VERCEL_RUNTIME_SECRET:'breve'},503],
    [host,null,{CORTE_VERCEL_RUNTIME_SECRET:'z'.repeat(48)+'\n'},503],
  ]) {
    let consultas = 0;
    const r = await dirigirCarga(new Request(cliente + '/api/cloud/import', {method:'POST',
      headers:hostCabecera ? {host:hostCabecera} : {}}), {...env, ...configuracion}, () => { consultas++; return resolver(); });
    assert.equal(consultas,0);
    assert.equal(r.status,estado); assert.equal(enviado(r,'x-corte-runtime-secret'),null);
    assert.equal(r.headers.get('x-middleware-rewrite'),null);
  }
});

test('la resolución fallida o un dominio inesperado produce error recuperable sin redirección ni credenciales', async () => {
  for (const consultar of [
    () => { throw Error('Agotado'); }, () => new Response(null,{status:302,headers:{location:'https://otra.example'}}),
    () => new Response(null,{status:503}), () => new Response('html'), () => new Response('{', {headers:{'content-type':'application/json'}}),
    ...['https://fuera.example',sandbox + '.otra.example','https://sub.' + sandbox.slice(8),
      'https://usuario@sb-8000.vercel.run',sandbox + '/x',sandbox + '?destino=otro',
      sandbox + ':443',sandbox + '/',sandbox + '#',sandbox.replace('https:', 'http:')].map(origin => () => Response.json({origin})),
  ]) {
    const r = await dirigirCarga(crear('/api/cloud/import'),env,consultar);
    assert.equal(r.status,503); assert.equal(r.headers.get('retry-after'),'10');
    assert.equal(enviado(r,'x-corte-runtime-secret'),null); assert.equal(r.headers.get('x-middleware-rewrite'),null);
    assert.equal((await r.json()).error.codigo,'conexion_no_disponible');
  }
});

test('limpia cookies de infraestructura y cabeceras de dirección sin atribución de Vercel', async () => {
  for (const ip of [null,'999.1.2.3','1.2.3.4, 192.0.2.7','abcd::::1','192.0.2.001']) {
    const cabeceras = {'x-forwarded-for':'192.0.2.1','x-corte-client-ip':'192.0.2.3',cookie:'_vercel_jwt=privado'};
    if (ip !== null) cabeceras['x-vercel-forwarded-for'] = ip;
    const r = await dirigirCarga(crear('/api/cloud/import','POST',cabeceras),env,resolver);
    assert.equal(enviado(r,'x-corte-client-ip'),null); assert.equal(enviado(r,'cookie'),null);
  }
});
