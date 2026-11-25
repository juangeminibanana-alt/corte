/* Punto de entrada de la interfaz de Corte (BUILD_SPEC §8.1, orden de 02 §4.1): fuentes → tokens → base → App. */
import './estilos/fuentes.css';
import './estilos/tokens.css';
import './estilos/base.css';
import '../../design-system/tokens.css';
import './estilos/shop.css';
import { createRoot } from 'react-dom/client';
import { lazy, Suspense } from 'react';
import { useRuta } from './app/navegacion';
const SalaVideo = lazy(async () => ({ default: (await import('./reproductor/SalaVideo')).SalaVideo }));
import { AccesoNube } from './nube/AccesoNube';
import { AprobarDispositivo } from './nube/AprobarDispositivo';
const App = lazy(async () => ({ default: (await import('./raiz/App')).App }));
import { AccesoGoogleWindows } from './nube/AccesoGoogleWindows';

const contenedor = document.getElementById('raiz');
if (!contenedor) throw new Error('Falta el contenedor #raiz en index.html');
if (/^\/conexion\/tendencias\/?$/.test(window.location.pathname) && !window.location.hash) {
  window.history.replaceState(window.history.state, '', '#/tendencias?conexion=1');
}
if (/^\/estudio\/tendencias\/?$/.test(window.location.pathname) && !window.location.hash) {
  window.history.replaceState(window.history.state, '', '#/tendencias');
}

const soloPublico = document.querySelector('meta[name="cutgc-publico"]') !== null;
function Entrada() {
  const sala = useRuta().ruta === '/ver-video';
  if (soloPublico) return <SalaVideo soloPublico />;
  const camino = window.location.pathname.replace(/\/$/, '');
  if (camino === '/acceso-windows') return <AccesoGoogleWindows />;
  if (camino === '/conectar-dispositivo') return <AccesoNube><AprobarDispositivo /></AccesoNube>;
  if (sala) return <SalaVideo soloPublico={false} />;
  return <AccesoNube><App /></AccesoNube>;
}
createRoot(contenedor).render(<Suspense fallback={<p role="status">Abriendo CUTGC…</p>}><Entrada /></Suspense>);
