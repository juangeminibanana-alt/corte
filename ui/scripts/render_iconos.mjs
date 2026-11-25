#!/usr/bin/env node
/**
 * Corte · íconos (04 §A.11 y §D.4; BUILD_SPEC §3.1: build-empaquetado). Pillow no rasteriza SVG: resvg-js 2.6.2 hace
 * cada PNG a su tamaño nativo (más nítido que reducir uno grande) y Pillow (del .venv-hub) arma el .ico.
 *
 * Dos formas de uso:
 *
 *   node ui/scripts/render_iconos.mjs
 *     Regenera branding/ y las copias de cada cliente desde spec/assets/isotipo.svg y letras.svg:
 *       branding/icono.svg, icono_pequeno.svg, icono_capa_frontal.svg, icono_monocromo.svg  (copias con los nombres de 04)
 *       branding/png/icono-<t>.png      16, 20, 24, 32, 40, 48, 64, 96, 128, 256, 512, 1024 (16–32 px desde icono_pequeno)
 *       branding/CreatorHub.ico         16–256 px (10 capas) con tools/generar_ico.py y el Python del .venv-hub
 *       branding/android/res/mipmap-<densidad>/ic_launcher.png, ic_launcher_round.png (48 dp) e
 *         ic_launcher_foreground.png, ic_launcher_monochrome.png (capas adaptables de 108 dp) en mdpi…xxxhdpi
 *       branding/android/play_store_512.png
 *       branding/manifiesto.json        tamaño y SHA-256 de cada archivo y de cada SVG de origen
 *     Android usa VectorDrawable en las capas adaptables y sus iconos PNG de respaldo. Flutter web usa PNG de PWA.
 *
 *   node ui/scripts/render_iconos.mjs <icono.svg> <salida> [icono_pequeno.svg]
 *     La forma literal de 04 §D.4 (la usa scripts/build_windows.ps1, paso 2): solo los 12 icono-<t>.png en <salida>.
 *
 * Al terminar comprueba el ancho y el alto de cada PNG (encabezado IHDR) y los tamaños del .ico (ICONDIR); si algo no
 * cuadra sale con código 1.
 */
import { Resvg } from '@resvg/resvg-js';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TAMANOS_PNG = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256, 512, 1024];
export const TAMANOS_ICO = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
/** Densidades de Android: ícono clásico de 48 dp y capas adaptables de 108 dp (factor mdpi = 1). */
export const DENSIDADES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

const UI = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RAIZ = resolve(UI, '..');
const FONDO_MARCA = '#0B0D13';

/** Renderiza un SVG (ruta o texto) a PNG cuadrado de `t` px con fondo transparente. */
function renderizar(svg, t) {
  const fuente = svg.trimStart().startsWith('<') ? svg : readFileSync(svg);
  return new Resvg(fuente, { fitTo: { mode: 'width', value: t }, background: 'rgba(0,0,0,0)' }).render().asPng();
}

/** Ancho y alto del encabezado IHDR de un PNG. */
export function medidasPng(bytes) {
  const firma = '89504e470d0a1a0a';
  if (bytes.subarray(0, 8).toString('hex') !== firma) throw new Error('no es un PNG');
  return { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) };
}

/** Tamaños declarados en el directorio de un .ico (0 = 256). */
export function tamanosIco(bytes) {
  if (bytes.readUInt16LE(0) !== 0 || bytes.readUInt16LE(2) !== 1) throw new Error('no es un .ico');
  const n = bytes.readUInt16LE(4);
  const salida = [];
  for (let i = 0; i < n; i++) {
    const w = bytes[6 + 16 * i] || 256;
    const h = bytes[7 + 16 * i] || 256;
    if (w !== h) throw new Error(`capa ${i} no cuadrada: ${w}x${h}`);
    salida.push(w);
  }
  return salida.sort((a, b) => a - b);
}

/** La forma literal de 04 §D.4: icono-<t>.png en `salida`, 16–32 px desde el SVG pequeño si existe. */
export function renderizarPngs(svgGrande, salida, svgChico) {
  mkdirSync(salida, { recursive: true });
  const hechos = [];
  for (const t of TAMANOS_PNG) {
    const fuente = t <= 32 && svgChico && existsSync(svgChico) ? svgChico : svgGrande;
    const ruta = join(salida, `icono-${t}.png`);
    writeFileSync(ruta, renderizar(fuente, t));
    hechos.push(ruta);
  }
  return hechos;
}

/** Ícono redondo de Android: el maestro recortado a un círculo inscrito (el círculo cae dentro del cuadrado redondeado). */
function svgRedondo(svgMaestro) {
  const interior = readFileSync(svgMaestro, 'utf8').replace(/<\?xml[^>]*>\s*/, '');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">' +
    '<defs><clipPath id="corte-circulo"><circle cx="512" cy="512" r="512"/></clipPath></defs>' +
    `<g clip-path="url(#corte-circulo)">${interior}</g></svg>`;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function listar(dir) {
  const salida = [];
  for (const nombre of readdirSync(dir)) {
    const ruta = join(dir, nombre);
    if (statSync(ruta).isDirectory()) salida.push(...listar(ruta));
    else salida.push(ruta);
  }
  return salida;
}

function verificarPng(ruta, t, errores) {
  try {
    const { w, h } = medidasPng(readFileSync(ruta));
    if (w !== t || h !== t) errores.push(`${relative(RAIZ, ruta)} mide ${w}x${h} (esperado ${t}x${t})`);
  } catch (e) {
    errores.push(`${relative(RAIZ, ruta)}: ${e.message}`);
  }
}

function guardarRuta(ruta, contenido) {
  const bytes = Buffer.isBuffer(contenido) ? contenido : Buffer.from(contenido);
  if (existsSync(ruta) && readFileSync(ruta).equals(bytes)) return;
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, bytes);
}

/** Los maestros son paths sólidos con un viewBox de origen (0,0). */
function leerTrazado(ruta) {
  const svg = readFileSync(ruta, 'utf8');
  const [ancho, alto] = (svg.match(/\bviewBox="0 0 ([\d.]+) ([\d.]+)"/)?.slice(1) ?? []).map(Number);
  const paths = [...svg.matchAll(/<path\b([^>]+)>/g)].map(([, attrs]) => ({
    d: attrs.match(/\bd="([^"]+)"/)?.[1],
    fill: attrs.match(/\bfill="(#[0-9a-fA-F]{6})"/)?.[1],
  }));
  if (!(ancho > 0 && alto > 0 && paths.length && paths.every(({ d }) => d)) ||
      /<text\b|\b(?:stroke|transform)\s*=/.test(svg)) {
    throw new Error(`${relative(RAIZ, ruta)} requiere viewBox (0,0) y paths sólidos sin transformar.`);
  }
  return { svg, ancho, alto, paths };
}

function grupoSvg({ paths }, transformacion, colorMono) {
  const contenido = paths.map(({ d, fill }) =>
    `    <path d="${d}" fill="${colorMono ?? fill ?? 'currentColor'}"/>`).join('\n');
  const transform = transformacion ? ` transform="${transformacion}"` : '';
  return `  <g${transform}>\n${contenido}\n  </g>`;
}

function centrar({ ancho, alto }, viewport, anchoDibujado) {
  const escala = anchoDibujado / ancho;
  return {
    x: (viewport - anchoDibujado) / 2,
    y: (viewport - alto * escala) / 2,
    escala,
  };
}

function grupoCentrado(isotipo, viewport, anchoDibujado, colorMono) {
  const { x, y, escala } = centrar(isotipo, viewport, anchoDibujado);
  return grupoSvg(isotipo, `translate(${x} ${y}) scale(${escala})`, colorMono);
}

function lienzoSvg(ancho, alto, anchoArchivo, altoArchivo, interior) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ancho} ${alto}" width="${anchoArchivo}" height="${altoArchivo}" role="img" aria-label="CUTGC">\n  <title>CUTGC</title>\n${interior}\n</svg>\n`;
}

function vectorAndroid(isotipo, adaptable, monocromo) {
  const viewport = adaptable ? 108 : 40;
  const dp = adaptable ? 108 : 24;
  const { x, y, escala } = centrar(isotipo, viewport, adaptable ? 56 : 34);
  const paths = isotipo.paths.map(({ d, fill }) =>
    `        <path android:pathData="${d}" android:fillColor="${monocromo ? '#FFFFFFFF' : fill}" />`).join('\n');
  return '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<!-- Generado por ui/scripts/render_iconos.mjs. -->\n' +
    '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n' +
    `    android:width="${dp}dp" android:height="${dp}dp"\n` +
    `    android:viewportWidth="${viewport}" android:viewportHeight="${viewport}">\n` +
    `    <group android:translateX="${x}" android:translateY="${y}" android:scaleX="${escala}" android:scaleY="${escala}">\n${paths}\n    </group>\n</vector>\n`;
}

/** Dart no necesita interpretar SVG al abrir la aplicación. */
function operacionesDart(d) {
  const token = /[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
  const tokens = d.match(token) ?? [];
  if (d.replace(token, '').replace(/[\s,]/g, '')) {
    throw new Error('El trazado de marca contiene caracteres no admitidos.');
  }
  const cantidad = { M: 2, L: 2, H: 1, V: 1, C: 6 };
  const metodos = { M: 'moveTo', L: 'lineTo', H: 'lineTo', V: 'lineTo', C: 'cubicTo' };
  const resultado = [];
  let codigo;
  let x = 0, y = 0;
  let inicioX = 0, inicioY = 0;
  for (let i = 0; i < tokens.length;) {
    if (/^[A-Za-z]$/.test(tokens[i])) codigo = tokens[i++];
    if (codigo === 'Z') {
      resultado.push('close()');
      x = inicioX;
      y = inicioY;
      codigo = undefined;
      continue;
    }
    const n = cantidad[codigo];
    const puntos = tokens.slice(i, i + n).map(Number);
    if (!n || puntos.length !== n || puntos.some((v) => !Number.isFinite(v))) {
      throw new Error(`El trazado de marca contiene una operación no admitida: ${codigo}.`);
    }
    i += n;
    const coords = codigo === 'H' ? [puntos[0], y] : codigo === 'V' ? [x, puntos[0]] : puntos;
    [x, y] = coords.slice(-2);
    resultado.push(`${metodos[codigo]}(${coords.join(', ')})`);
    if (codigo === 'M') {
      [inicioX, inicioY] = [x, y];
      codigo = 'L';
    }
  }
  return resultado;
}

function cascadaDart(paths, sangria) {
  return paths.flatMap(({ d }) => operacionesDart(d)).map((op) => `${sangria}..${op}`).join('\n');
}

function geometriaDart(isotipo, letras, anchoLogo, baseX, baseY) {
  const marcas = isotipo.paths.map(({ d, fill }) =>
    `  (Color(0xFF${fill.slice(1)}), Path()\n${cascadaDart([{ d }], '    ')}),`).join('\n');
  return '// Generado por ui/scripts/render_iconos.mjs desde los trazados de spec/assets/.\n' +
    "import 'dart:ui';\n\n" +
    `const double corteMarkWidth = ${isotipo.ancho};\nconst double corteMarkHeight = ${isotipo.alto};\n` +
    `const double corteLogoWidth = ${anchoLogo};\nconst double corteLogoHeight = ${isotipo.alto};\n` +
    `const double corteWordmarkWidth = ${letras.ancho};\nconst double corteWordmarkHeight = ${letras.alto};\n` +
    `const double corteWordmarkX = ${baseX};\nconst double corteWordmarkY = ${baseY};\n\n` +
    `final corteMarkPaths = <(Color, Path)>[\n${marcas}\n];\n\n` +
    `final corteWordmarkPath = Path()\n${cascadaDart(letras.paths, '  ')};\n`;
}

function guardarLamina(isotipo, letras, baseX, baseY) {
  const firma = (x, y, escala, texto, marca) =>
    `<g transform="translate(${x} ${y}) scale(${escala})">${grupoSvg(isotipo, null, marca)}
    ${grupoSvg(letras, `translate(${baseX} ${baseY})`, texto)}</g>`;
  const palette = [
    ['Coral', '#FE2C55'], ['Cian', '#25F4EE'],
    ['Cromo', FONDO_MARCA], ['Blanco', '#FFFFFF'],
  ];
  const muestras = palette.map(([nombre, color], i) => {
    const x = 108 + i * 389;
    return `<rect x="${x}" y="860" width="334" height="70" rx="12" fill="${color}" stroke="#E4E8EE"/>
    <text x="${x}" y="973" class="nombre">${nombre}</text>
    <text x="${x}" y="1006" class="nota">${color}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1720 1100" width="1720" height="1100">
  <style>text{font-family:"CUTGC Web Sans",sans-serif;fill:#141722}.titulo{font-size:60px;font-weight:700}
  .nombre{font-size:26px;font-weight:700}.nota{font-size:22px;fill:#596272}.sobre-oscuro{fill:#F7F8FC}</style>
  <rect width="1720" height="1100" fill="#F6F7F9"/>
  <text x="72" y="106" class="titulo">Identidad visual</text>
  <text x="72" y="158" class="nota">CUTGC · Línea original</text>
  <path d="M72 199H1648" stroke="#E4E8EE"/>
  <rect x="72" y="229" width="992" height="495" rx="24" fill="${FONDO_MARCA}"/>
  <text x="108" y="289" class="nombre sobre-oscuro">Marca sobre cromo</text>
  ${firma(187, 406, 3.15, '#FFFFFF')}
  <rect x="1092" y="229" width="556" height="236" rx="24" fill="white" stroke="#E4E8EE"/>
  <text x="1125" y="285" class="nombre">Marca sobre claro</text>
  ${firma(1167, 336, 1.7, FONDO_MARCA)}
  <rect x="1092" y="488" width="556" height="236" rx="24" fill="white" stroke="#E4E8EE"/>
  <text x="1125" y="544" class="nombre">A una tinta</text>
  ${firma(1167, 595, 1.7, FONDO_MARCA, FONDO_MARCA)}
  <rect x="72" y="752" width="1576" height="296" rx="24" fill="white" stroke="#E4E8EE"/>
  <text x="108" y="818" class="nombre">Paleta de marca</text>
  ${muestras}
  </svg>`;
  const font = join(RAIZ, 'client_flutter/assets/fonts/CUTGCWebSans.ttf');
  const png = new Resvg(svg, {
    font: { fontFiles: [font], loadSystemFonts: false, defaultFontFamily: 'CUTGC Web Sans' },
  }).render().asPng();
  guardarRuta(join(RAIZ, 'design-system/assets/identidad-cutgc.png'), png);
}

function regenerarVectores(assets) {
  const isotipo = leerTrazado(join(assets, 'isotipo.svg'));
  const letras = leerTrazado(join(assets, 'letras.svg'));
  if (isotipo.paths.length !== 2 || isotipo.paths.some(({ fill }) => !fill) || letras.paths.length !== 5) {
    throw new Error('El maestro de CUTGC requiere dos cortes en color y cinco letras trazadas.');
  }
  const anchoLogo = Number((isotipo.ancho + 9.405 + letras.ancho).toFixed(3));
  const baseX = Number((anchoLogo - letras.ancho).toFixed(3));
  const baseY = 6.306;
  const variantes = [
    ['logotipo.svg', '#FFFFFF', undefined],
    ['logotipo-sobre-claro.svg', FONDO_MARCA, undefined],
    ['logotipo-mono.svg', FONDO_MARCA, FONDO_MARCA],
    ['logotipo-mono-blanco.svg', '#FFFFFF', '#FFFFFF'],
  ];

  const cuadrado = (viewport, tamano, contenido) => lienzoSvg(viewport, viewport, tamano, tamano, contenido);
  const fondo = (redondeado) =>
    `  <rect width="40" height="40"${redondeado ? ' rx="9"' : ''} fill="${FONDO_MARCA}"/>`;
  const icono = (t) => cuadrado(40, t, fondo(true) + '\n' + grupoCentrado(isotipo, 40, 32));
  guardarRuta(join(assets, 'icon.svg'), icono(1024));
  guardarRuta(join(assets, 'icon-16.svg'), icono(16));
  guardarRuta(join(assets, 'icon-capa-frontal.svg'), cuadrado(108, 1024, grupoCentrado(isotipo, 108, 56)));
  guardarRuta(join(assets, 'icon-monocromo.svg'), cuadrado(108, 1024, grupoCentrado(isotipo, 108, 56, '#FFFFFF')));
  guardarRuta(join(assets, 'isotipo-mono.svg'), lienzoSvg(isotipo.ancho, isotipo.alto, isotipo.ancho,
    isotipo.alto, grupoSvg(isotipo, null, FONDO_MARCA)));
  guardarRuta(join(UI, 'public', 'favicon.svg'), icono(40));

  const flutterWeb = join(RAIZ, 'client_flutter', 'web');
  guardarRuta(join(flutterWeb, 'icons', 'isotipo.svg'), isotipo.svg);
  guardarRuta(join(flutterWeb, 'favicon.png'), renderizar(icono(64), 64));
  for (const [archivo, colorLetras, colorMarca] of variantes) {
    const contenido = grupoSvg(isotipo, null, colorMarca) + '\n' +
      grupoSvg(letras, `translate(${baseX} ${baseY})`, colorLetras);
    const logo = lienzoSvg(anchoLogo, isotipo.alto, anchoLogo, isotipo.alto, contenido);
    guardarRuta(join(assets, archivo), logo);
    if (!colorMarca) guardarRuta(join(flutterWeb, 'icons', archivo), logo);
  }
  const mascara = cuadrado(40, 512, fondo(false) + '\n' + grupoCentrado(isotipo, 40, 27));
  for (const t of [192, 512]) {
    guardarRuta(join(flutterWeb, 'icons', `Icon-${t}.png`), renderizar(icono(t), t));
    guardarRuta(join(flutterWeb, 'icons', `Icon-maskable-${t}.png`), renderizar(mascara, t));
  }

  for (const cliente of ['client_flutter/android', 'android']) {
    const drawable = join(RAIZ, cliente, 'app', 'src', 'main', 'res', 'drawable');
    guardarRuta(join(drawable, 'ic_launcher_frente.xml'), vectorAndroid(isotipo, true, false));
    guardarRuta(join(drawable, 'ic_launcher_monocromo.xml'), vectorAndroid(isotipo, true, true));
  }
  guardarRuta(join(RAIZ, 'client_flutter/android/app/src/main/res/drawable/ic_notificacion.xml'), vectorAndroid(isotipo, false, true));
  guardarRuta(join(RAIZ, 'client_flutter/lib/ui/brand_mark_geometry.dart'),
    geometriaDart(isotipo, letras, anchoLogo, baseX, baseY));
  guardarLamina(isotipo, letras, baseX, baseY);
}

/** Modo completo: spec/assets → branding/ y clientes. */
function regenerarBranding() {
  const assets = join(RAIZ, 'spec', 'assets');
  const branding = join(RAIZ, 'branding');
  const pythonVenv = join(RAIZ, '.venv-hub', 'Scripts', 'python.exe');
  const py = process.env.CORTE_ICON_PYTHON || pythonVenv;
  if (!existsSync(py)) throw new Error(`Falta Python con Pillow: prepara ${relative(RAIZ, pythonVenv)} o define CORTE_ICON_PYTHON.`);

  regenerarVectores(assets);
  const fuentes = {
    'icono.svg': join(assets, 'icon.svg'),
    'icono_pequeno.svg': join(assets, 'icon-16.svg'),
    'icono_capa_frontal.svg': join(assets, 'icon-capa-frontal.svg'),
    'icono_monocromo.svg': join(assets, 'icon-monocromo.svg'),
  };
  for (const [nombre, ruta] of Object.entries(fuentes)) {
    if (!existsSync(ruta)) throw new Error(`Falta el SVG maestro ${relative(RAIZ, ruta)} (${nombre})`);
  }
  mkdirSync(branding, { recursive: true });
  for (const [nombre, ruta] of Object.entries(fuentes)) copyFileSync(ruta, join(branding, nombre));
  const grande = join(branding, 'icono.svg');
  const chico = join(branding, 'icono_pequeno.svg');
  const frontal = join(branding, 'icono_capa_frontal.svg');
  const mono = join(branding, 'icono_monocromo.svg');

  const errores = [];
  const carpetaPng = join(branding, 'png');
  renderizarPngs(grande, carpetaPng, chico);
  for (const t of TAMANOS_PNG) verificarPng(join(carpetaPng, `icono-${t}.png`), t, errores);

  const ico = join(branding, 'CreatorHub.ico');
  execFileSync(py, ['-I', join(RAIZ, 'tools', 'generar_ico.py'), carpetaPng, ico], { stdio: 'inherit' });
  copyFileSync(ico, join(RAIZ, 'client_flutter', 'windows', 'runner', 'resources', 'app_icon.ico'));
  const capas = tamanosIco(readFileSync(ico));
  if (capas.join(',') !== TAMANOS_ICO.join(',')) errores.push(`CreatorHub.ico trae [${capas}] (esperado [${TAMANOS_ICO}])`);

  const redondo = svgRedondo(grande);
  for (const [densidad, f] of Object.entries(DENSIDADES)) {
    const carpeta = join(branding, 'android', 'res', `mipmap-${densidad}`);
    mkdirSync(carpeta, { recursive: true });
    const clasico = Math.round(48 * f);
    const adaptable = Math.round(108 * f);
    const piezas = [
      ['ic_launcher.png', grande, clasico],
      ['ic_launcher_round.png', redondo, clasico],
      ['ic_launcher_foreground.png', frontal, adaptable],
      ['ic_launcher_monochrome.png', mono, adaptable],
    ];
    for (const [nombre, fuente, t] of piezas) {
      const ruta = join(carpeta, nombre);
      writeFileSync(ruta, renderizar(fuente, t));
      verificarPng(ruta, t, errores);
    }
    const flutterMipmap = join(RAIZ, 'client_flutter/android/app/src/main/res', `mipmap-${densidad}`, 'ic_launcher.png');
    copyFileSync(join(carpeta, 'ic_launcher.png'), flutterMipmap);
  }
  const tienda = join(branding, 'android', 'play_store_512.png');
  writeFileSync(tienda, renderizar(grande, 512));
  verificarPng(tienda, 512, errores);

  if (errores.length) return { errores };

  const archivos = listar(branding)
    .filter((r) => !r.endsWith(`${sep}manifiesto.json`))
    .map((r) => {
      const b = readFileSync(r);
      return { ruta: relative(branding, r).split(sep).join('/'), bytes: b.length, sha256: sha256(b) };
    })
    .sort((a, b) => a.ruta.localeCompare(b.ruta));
  const maestros = ['isotipo.svg', 'letras.svg', 'logotipo.svg', 'logotipo-sobre-claro.svg',
    'logotipo-mono.svg', 'logotipo-mono-blanco.svg'];
  const origen = Object.fromEntries([...maestros.map((nombre) => join(assets, nombre)), ...Object.values(fuentes)]
    .map((r) => [relative(RAIZ, r).split(sep).join('/'), sha256(readFileSync(r))]));
  const manifiesto = {
    generado_por: 'ui/scripts/render_iconos.mjs (no editar a mano: se regenera desde spec/assets)',
    resvg_js: JSON.parse(readFileSync(join(UI, 'node_modules', '@resvg', 'resvg-js', 'package.json'), 'utf8')).version,
    origen,
    archivos,
  };
  writeFileSync(join(branding, 'manifiesto.json'), JSON.stringify(manifiesto, null, 2) + '\n');
  return { errores, archivos, capas };
}

function principal() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    const { errores, archivos, capas } = regenerarBranding();
    if (errores.length) {
      console.error(`render_iconos: FALLA (${errores.length})`);
      for (const e of errores) console.error(`  - ${e}`);
      process.exitCode = 1;
      return;
    }
    const androids = archivos.filter((a) => a.ruta.startsWith('android/')).length;
    console.log(`render_iconos: OK · branding/ con ${archivos.length} archivos · ${TAMANOS_PNG.length} PNG (16–1024) · ` +
      `CreatorHub.ico con ${capas.length} tamaños [${capas.join(', ')}] · ${androids} PNG de Android (mipmap mdpi–xxxhdpi + tienda)`);
    return;
  }
  const [svgGrande, salida, svgChico] = args;
  if (!svgGrande || !salida) {
    console.error('Uso: node render_iconos.mjs [<icono.svg> <salida> [icono_pequeno.svg]]');
    process.exitCode = 2;
    return;
  }
  const hechos = renderizarPngs(svgGrande, salida, svgChico);
  const errores = [];
  TAMANOS_PNG.forEach((t, i) => verificarPng(hechos[i], t, errores));
  if (errores.length) {
    console.error(`render_iconos: FALLA (${errores.length})`);
    for (const e of errores) console.error(`  - ${e}`);
    process.exitCode = 1;
    return;
  }
  console.log(`render_iconos: ${hechos.length} PNG en ${salida}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) principal();
