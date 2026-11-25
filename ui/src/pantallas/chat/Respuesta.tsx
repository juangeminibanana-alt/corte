import { useState, type ReactNode } from 'react';
import { Copy, Check } from 'lucide-react';
import { copiarTexto } from '@/plataforma';
import { ImagenGenerada } from './ImagenGenerada';
import type { ImagenChat } from './servicio';
import css from './chat.module.css';

const inline = (s: string) => s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((p, i) =>
  p.startsWith('**') && p.endsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong>
    : p.startsWith('`') && p.endsWith('`') ? <code key={i}>{p.slice(1, -1)}</code> : p);
const lista = /^\s*(?:([-*•])|(\d+)[.)])\s+(.+)$/;
function bloques(texto: string): ReactNode[] {
  const lineas = texto.replace(/\r\n?/g, '\n').split('\n'), elementos: ReactNode[] = [];
  let i = 0;
  while (i < lineas.length) {
    const linea = lineas[i++] ?? '', key = i;
    if (!linea.trim()) continue;
    if (linea.trim().startsWith('```')) {
      const partes: string[] = [];
      while (i < lineas.length && !lineas[i]?.trim().startsWith('```')) partes.push(lineas[i++]!);
      if (i < lineas.length) i++;
      elementos.push(<pre key={key}><code>{partes.join('\n')}</code></pre>); continue;
    }
    if (/^#{1,6}\s+/.test(linea)) { elementos.push(<h3 key={key}>{inline(linea.replace(/^#{1,6}\s+/, ''))}</h3>); continue; }
    const primero = linea.match(lista);
    if (primero) {
      const numerada = !!primero[2], items = [primero[3]!];
      while (i < lineas.length) {
        const siguiente = lineas[i]?.match(lista);
        if (!siguiente || !!siguiente[2] !== numerada) break;
        items.push(siguiente[3]!); i++;
      }
      const hijos = items.map((t, j) => <li key={j}>{inline(t)}</li>);
      elementos.push(numerada ? <ol key={key} start={Number(primero[2])}>{hijos}</ol> : <ul key={key}>{hijos}</ul>); continue;
    }
    const parrafo = [linea];
    while (i < lineas.length && lineas[i]?.trim() && !lista.test(lineas[i]!) && !/^(#{1,6}\s+|\s*```)/.test(lineas[i]!)) parrafo.push(lineas[i++]!);
    elementos.push(<p key={key}>{inline(parrafo.join('\n'))}</p>);
  }
  return elementos;
}
export function Respuesta({ texto, imagenes, scope, chat }: { texto: string; imagenes: ImagenChat[]; scope: string; chat: string }) {
  const [resultado, setResultado] = useState('');
  async function copiar() {
    try { setResultado(await copiarTexto(texto) ? 'Copiado' : 'Selecciona el texto para copiarlo.'); }
    catch { setResultado('Selecciona el texto para copiarlo.'); }
  }
  return <div className={css.respuesta}>
    {texto.trim() && <div className={css.markdown}>{bloques(texto)}</div>}
    {imagenes.map((imagen, i) => <ImagenGenerada key={imagen.id} imagen={imagen} scope={scope} chat={chat}
      descripcion={imagenes.length === 1 ? 'Imagen generada por Codex' : `Imagen ${i + 1} de ${imagenes.length} generada por Codex`} />)}
    {texto.trim() && <div className={css.copia}><button type="button" className={css.icono} onClick={() => void copiar()} aria-label="Copiar respuesta" title="Copiar respuesta">{resultado === 'Copiado' ? <Check size={16} /> : <Copy size={16} />}</button>
      <small role="status">{resultado}</small></div>}</div>;
}
