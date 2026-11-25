/** Un único documento para la sala pública, sin cargar el cliente privado ni hacer peticiones de arranque. */
import { build } from 'vite';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ui = fileURLToPath(new URL('../', import.meta.url));
const src = resolve(ui, 'src');
const entry = resolve(src,'reproductor/entradaPublica.tsx');
const { version } = JSON.parse(await readFile(resolve(ui, '../version.json'), 'utf8'));
const bundled = await build({
  root:ui, configFile:false, publicDir:false,
  resolve:{alias:[{find:'@/contrato',replacement:resolve(ui,'../spec/contrato.ts')},{find:'@',replacement:src},{find:'@firmas',replacement:resolve(ui,'../spec/ui_firmas')}]},
  define:{__VERSION_APP__:JSON.stringify(version), __ORIGEN_SERVICIO__:'window.location.origin','process.env.NODE_ENV':JSON.stringify('production')},
  build:{write:false, minify:true, lib:{entry, name:'CUTGC', formats:['iife']}, cssCodeSplit:false, cssMinify:true},
});
const output = (Array.isArray(bundled) ? bundled[0] : bundled).output;
const scripts = output.filter(item => item.type === 'chunk');
const css = output.filter(item => item.type === 'asset' && item.fileName.endsWith('.css'));
if (scripts.length !== 1 || css.length !== 1 || output.length !== 2) throw new Error('La sala necesita exactamente un script y una hoja de estilos.');
const tema = await readFile(resolve(ui,'public/tema-inicial.js'),'utf8');
const js = (tema + '\n;' + scripts[0].code).replace(/\r\n?/g,'\n').replace(/<\/script/gi,'<\\/script');
const hash = createHash('sha256').update(js).digest('base64');
const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
const html = `<!doctype html><html lang="es-MX" data-theme="light"><head><meta charset="utf-8"><meta name="cutgc-publico" content="visor"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark"><link rel="icon" href="data:,"><title>Ver un video · CUTGC</title><style>${css[0].source}</style></head><body><div id="raiz"></div><script>${js}</script></body></html>`;
const destino = resolve(ui, '.vercel-publico');
await mkdir(destino,{recursive:true});
await writeFile(resolve(destino,'ver-publicacion.html'),html);
await writeFile(resolve(destino,'csp.txt'),csp);
