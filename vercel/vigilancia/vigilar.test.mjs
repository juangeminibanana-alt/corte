import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { vigilar } from './vigilar.mjs';

test('reinicia el sondeo tras un drenaje sin duplicar intenciones del usuario', async () => {
  const c = new AbortController();
  const esperas = [];
  const env = {CUTGC_WEB_ORIGIN:'https://estudio.example', CRON_SECRET:'solo-prueba'};
  let veces = 0;
  await vigilar({env, signal:c.signal, consultar:async (url,opts) => {
    assert.equal(url.href,env.CUTGC_WEB_ORIGIN+'/api/vercel/keepalive');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.authorization,'Bearer solo-prueba');
    return ++veces === 1 ? new Response(null,{status:503}) : Response.json({ok:true});
  }, pausa:async ms => { esperas.push(ms); if (esperas.length === 2) c.abort(); }});
  assert.deepEqual(esperas,[1000,30000]); assert.equal(veces,2);
});
