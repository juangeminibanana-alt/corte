// Comprueba el propietario del planificador. Todas las decisiones de negocio siguen en Gunicorn.
import { setTimeout as esperar } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function vigilar({env=process.env, signal, consultar=fetch, pausa=esperar}) {
  const url = new URL(env.CUTGC_WEB_ORIGIN);
  if (url.protocol !== 'https:' || url.origin !== env.CUTGC_WEB_ORIGIN || !env.CRON_SECRET) {
    throw Error('Configura el dominio canónico y la credencial de vigilancia.');
  }
  url.pathname = '/api/vercel/keepalive';
  let fallos = 0;
  while (!signal.aborted) {
    try {
      const result = await consultar(url, {
        headers:{authorization:'Bearer ' + env.CRON_SECRET}, redirect:'error', cache:'no-store',
        signal:AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      });
      const sano = result.ok && (await result.json()).ok === true;
      await result.body?.cancel().catch(() => {});
      if (!sano) throw Error('Salud pendiente');
      fallos = 0;
    } catch {
      if (signal.aborted) break;
      if (fallos === 0) console.warn('El backend necesita recuperar su sesión en Vercel.');
      fallos++;
    }
    // Tras el drenaje del Sandbox, la siguiente consulta reanuda el único propietario del Drive.
    const ms = fallos ? Math.min(30_000, 1_000 * 2 ** Math.min(fallos - 1, 5)) : 30_000;
    await pausa(ms, undefined, {signal}).catch(error => { if (!signal.aborted) throw error; });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const control = new AbortController();
  process.once('SIGTERM', () => control.abort());
  process.once('SIGINT', () => control.abort());
  await vigilar({signal:control.signal});
}
