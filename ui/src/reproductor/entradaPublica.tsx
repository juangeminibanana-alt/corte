import '../estilos/fuentes.css';
import '../estilos/tokens.css';
import '../estilos/base.css';
import '../../../design-system/tokens.css';
import '../estilos/shop.css';
import { createRoot } from 'react-dom/client';
import { SalaVideo } from './SalaVideo';

const raiz = document.getElementById('raiz');
if (raiz) createRoot(raiz).render(<SalaVideo soloPublico />);
