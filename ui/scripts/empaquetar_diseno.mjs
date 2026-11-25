/** Publica la guía y comprueba las referencias visuales que consumen los clientes. */
import { access, cp, mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const source = fileURLToPath(new URL('../../design-system/', import.meta.url));
const target = fileURLToPath(new URL('../dist/diseno/', import.meta.url));
const masters = fileURLToPath(new URL('../../spec/assets/', import.meta.url));
const [guide, tokens, css] = await Promise.all(
  ['index.html', 'tokens.json', 'tokens.css'].map((file) => readFile(join(source, file), 'utf8')),
);
for (const [role, size] of Object.entries(JSON.parse(tokens).typography)) {
  if (!css.includes(`--cutgc-type-${role}: ${size}px;`)) {
    throw new Error(`Regenera los tokens antes de publicar. El tamaño de ${role} cambió.`);
  }
}
const signatures = [
  ['logotipo.svg', 'logotipo-cutgc.svg'],
  ['logotipo-sobre-claro.svg', 'logotipo-cutgc-claro.svg'],
  ['isotipo.svg', 'signo-cutgc.svg'],
];
for (const [master, asset] of signatures) {
  const [original, copy] = await Promise.all([
    readFile(join(masters, master), 'utf8'),
    readFile(join(source, 'assets', asset), 'utf8'),
  ]);
  if (original.replaceAll('\r\n', '\n') !== copy.replaceAll('\r\n', '\n')) {
    throw new Error(`Regenera la firma de la guía desde ${master} antes de publicar.`);
  }
}
const references = new Set(Array.from(guide.matchAll(/(?:src|href|poster)="(assets\/[^"]+)"/g), ([, asset]) => asset));
await Promise.all([...references].map((asset) => access(join(source, asset))));

await mkdir(target, { recursive: true });
for (const name of ['index.html', 'styles.css', 'tokens.css', 'tokens.json', 'guide.js', 'reglas.md', 'assets']) {
  await cp(join(source, name), join(target, name), { recursive: true });
}
