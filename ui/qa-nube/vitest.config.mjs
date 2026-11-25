import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
const politica = JSON.parse(readFileSync(new URL('../../hub/creatorhub/origen-servicio.json', import.meta.url), 'utf8'));
export default defineConfig({
  define: {
    __VERSION_APP__: JSON.stringify(JSON.parse(readFileSync(new URL('../../version.json', import.meta.url), 'utf8')).version),
    __ORIGEN_SERVICIO__: JSON.stringify(process.env.CUTGC_WEB_ORIGIN || politica.historico),
  },
  server: { fs: { allow: [
    fileURLToPath(new URL('..', import.meta.url)),
    fileURLToPath(new URL('../../spec', import.meta.url)),
  ] } },
  resolve: { alias: {
    '@/dominio': fileURLToPath(new URL('../src/dominio/index.ts', import.meta.url)),
    '@/componentes': fileURLToPath(new URL('../src/componentes/index.ts', import.meta.url)),
    '@/app': fileURLToPath(new URL('../src/app/index.ts', import.meta.url)),
    '@/bloques': fileURLToPath(new URL('../src/bloques/index.ts', import.meta.url)),
    '@/datos': fileURLToPath(new URL('../src/datos/index.ts', import.meta.url)),
    '@/plataforma': fileURLToPath(new URL('../src/plataforma/index.ts', import.meta.url)),
  } },
  test: { environment: 'happy-dom', include: ['qa-nube/*.spec.ts'], fsModuleCache: false },
});
