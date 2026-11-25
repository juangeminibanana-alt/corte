'use strict';

const byId = (id) => document.getElementById(id);
const root = document.documentElement;
const menuButton = byId('abrir-indice');
const sidebar = byId('indice');
const navigation = [...sidebar.querySelectorAll('nav a')];
const themeButton = byId('tema');
const notification = byId('avisos-guia');
const contrastSelect = byId('par-contraste');
const colorGroups = [
  ['colores-marca', [
    ['brand-coral', 'Coral de marca'], ['brand-cyan', 'Cian de marca'],
    ['chrome', 'Cromo'], ['action', 'Coral de acción'],
  ]],
  ['colores-interfaz', [
    ['canvas', 'Lienzo'], ['surface', 'Panel'], ['surface-raised', 'Elevación'],
    ['ink', 'Texto principal'], ['muted', 'Texto secundario'], ['line', 'Divisor'],
    ['input-border', 'Borde de control'], ['action-ink', 'Texto de acción'],
    ['focus', 'Foco'], ['selected', 'Selección'], ['success', 'Éxito'],
    ['warning', 'Atención'], ['danger', 'Error'],
  ]],
];
const varColor = (key) => getComputedStyle(root).getPropertyValue('--cutgc-' + key).trim();

root.dataset.js = 'true';

function setMenu(open, restoreFocus = false) {
  sidebar.toggleAttribute('data-open', open);
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Cerrar navegación' : 'Abrir navegación');
  if (restoreFocus) menuButton.focus();
}

menuButton.addEventListener('click', () => {
  setMenu(!sidebar.hasAttribute('data-open'));
  if (sidebar.hasAttribute('data-open')) navigation[0].focus({ preventScroll: true });
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && sidebar.hasAttribute('data-open')) setMenu(false, true);
});

document.addEventListener('pointerdown', (event) => {
  if (sidebar.hasAttribute('data-open') && !sidebar.contains(event.target) && !menuButton.contains(event.target)) {
    setMenu(false);
  }
});

for (const link of navigation) {
  link.addEventListener('click', () => {
    if (!sidebar.hasAttribute('data-open')) return;
    const section = document.querySelector(link.hash);
    setMenu(false);
    section.setAttribute('tabindex', '-1');
    section.focus({ preventScroll: true });
  });
}

let navigationFrame;
function highlightSection() {
  const top = document.querySelector('.toolbar').getBoundingClientRect().bottom + 28;
  let active = navigation[0];
  for (const link of navigation) {
    if (document.querySelector(link.hash).getBoundingClientRect().top <= top) active = link;
  }
  if (window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 16) {
    active = navigation[navigation.length - 1];
  }
  for (const link of navigation) {
    if (link === active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
  navigationFrame = null;
}

window.addEventListener('scroll', () => {
  if (!navigationFrame) navigationFrame = requestAnimationFrame(highlightSection);
}, { passive: true });
window.addEventListener('resize', highlightSection, { passive: true });
window.addEventListener('hashchange', highlightSection);
highlightSection();

let toastTimer;
function notify(message) {
  notification.textContent = message;
  notification.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    notification.hidden = true;
  }, 3200);
}

async function copyColor(value) {
  try {
    if (!navigator.clipboard) throw new Error('clipboard-unavailable');
    await navigator.clipboard.writeText(value);
  } catch {
    const previous = document.activeElement;
    const buffer = document.createElement('textarea');
    buffer.value = value;
    buffer.readOnly = true;
    buffer.className = 'copy-buffer';
    document.body.append(buffer);
    buffer.select();
    const copied = document.execCommand('copy');
    buffer.remove();
    previous.focus({ preventScroll: true });
    if (!copied) {
      notify('Código del color: ' + value);
      return;
    }
  }
  notify('Copiado: ' + value);
}

for (const [container, colors] of colorGroups) {
  for (const [key, label] of colors) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'swatch';
    button.dataset.color = key;
    button.style.setProperty('--swatch', 'var(--cutgc-' + key + ')');
    const color = document.createElement('span');
    color.className = 'swatch-color';
    const row = document.createElement('span');
    row.className = 'swatch-copy';
    row.innerHTML = '<span><strong></strong><code class="swatch-value"></code></span><svg class="icon" aria-hidden="true"><use href="#i-copy"></use></svg>';
    row.querySelector('strong').textContent = label;
    button.append(color, row);
    button.addEventListener('click', () => copyColor(varColor(key)));
    byId(container).append(button);
  }
}

function luminance(hex) {
  const toLinear = (component) => component <= .04045 ? component / 12.92 : ((component + .055) / 1.055) ** 2.4;
  const [r, g, b] = hex.slice(1).match(/.{2}/g).map((value) => toLinear(parseInt(value, 16) / 255));
  return r * .2126 + g * .7152 + b * .0722;
}

function renderContrast() {
  const [front, back] = contrastSelect.value.split('|').map(varColor);
  const values = [luminance(front), luminance(back)];
  const score = (Math.max(...values) + .05) / (Math.min(...values) + .05);
  const preview = byId('muestra-contraste');
  preview.style.color = front;
  preview.style.backgroundColor = back;
  const qualifier = score >= 4.5 ? 'AA para texto normal' : score >= 3 ? 'AA solo para texto grande' : 'Contraste insuficiente';
  byId('resultado-contraste').textContent =
    Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(score) + ':1 · ' + qualifier;
}

function applyTheme(theme) {
  root.dataset.theme = theme;
  themeButton.setAttribute('aria-pressed', String(theme === 'dark'));
  themeButton.querySelector('use').setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
  for (const swatch of document.querySelectorAll('[data-color]')) {
    swatch.querySelector('.swatch-value').textContent = varColor(swatch.dataset.color);
  }
  renderContrast();
}

let savedTheme;
try { savedTheme = localStorage.getItem('cutgc-design-theme'); } catch {}
applyTheme(savedTheme === 'dark' ? 'dark' : 'light');
themeButton.addEventListener('click', () => {
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(theme);
  try { localStorage.setItem('cutgc-design-theme', theme); } catch {}
});
contrastSelect.addEventListener('change', renderContrast);

const tabs = [...document.querySelectorAll('[role="tab"]')];
function activateTab(selected, moveFocus = false) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    byId(tab.getAttribute('aria-controls')).hidden = !active;
  }
  if (moveFocus) selected.focus();
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => activateTab(tab));
  tab.addEventListener('keydown', (event) => {
    const next = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    activateTab(tabs[next], true);
  });
});

const detailButton = byId('alternar-detalle');
detailButton.addEventListener('click', () => {
  const detail = byId('detalle-ejemplo');
  detail.hidden = !detail.hidden;
  detailButton.setAttribute('aria-expanded', String(!detail.hidden));
  detailButton.textContent = detail.hidden ? 'Ver detalle' : 'Ocultar detalle';
});

const editor = byId('editor-muestra');
const form = byId('formulario-muestra');
const stage = byId('etapa-muestra');
const dateField = byId('fecha-muestra');
let stageValue = 'Por planear';
let dateValue = '';
let editorOpener;

function refreshDateField() {
  byId('campo-fecha').hidden = stage.value !== 'Planeada';
  byId('error-fecha').hidden = true;
  dateField.removeAttribute('aria-invalid');
}

for (const button of document.querySelectorAll('.open-editor')) {
  button.addEventListener('click', () => {
    editorOpener = button;
    stage.value = stageValue;
    dateField.value = dateValue;
    byId('titulo-editor').textContent = stageValue === 'Por planear' ? 'Planear video' : 'Gestionar avance';
    refreshDateField();
    editor.showModal();
    stage.focus();
  });
}
for (const id of ['cerrar-editor', 'cancelar-editor']) {
  byId(id).addEventListener('click', () => editor.close());
}
editor.addEventListener('close', () => editorOpener?.focus());
stage.addEventListener('change', refreshDateField);
dateField.addEventListener('input', refreshDateField);
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (stage.value === 'Planeada' && !dateField.value) {
    byId('error-fecha').hidden = false;
    dateField.setAttribute('aria-invalid', 'true');
    dateField.focus();
    return;
  }
  stageValue = stage.value;
  dateValue = stageValue === 'Planeada' ? dateField.value : '';
  const rowState = byId('estado-demo');
  rowState.querySelector('.status-label').textContent = stageValue;
  rowState.className = 'status-tag ' + (stageValue === 'Video listo' ? 'status-success' : 'status-neutral');
  const dateText = byId('fecha-demo');
  dateText.hidden = !dateValue;
  dateText.textContent = dateValue
    ? Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(dateValue + 'T00:00:00Z'))
    : '';
  byId('accion-demo').textContent = stageValue === 'Por planear' ? 'Planear video' : 'Gestionar avance';
  editor.close();
  notify('Avance actualizado en la muestra de ejemplo.');
});

const motionLabels = { control: 'Selección confirmada', view: 'Vista abierta', intro: 'Marca lista' };
const motionStage = byId('escena-movimiento');
for (const button of document.querySelectorAll('.play-motion')) {
  button.addEventListener('click', () => {
    const kind = button.dataset.motion;
    motionStage.removeAttribute('data-motion');
    void motionStage.offsetWidth;
    if (kind === 'intro') {
      byId('firma-animada').src = 'assets/entrada-estudio.svg?repro=' + Date.now();
    }
    motionStage.dataset.motion = kind;
    byId('etiqueta-movimiento').textContent = motionLabels[kind];
  });
}
