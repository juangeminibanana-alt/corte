import { useState, type ReactElement } from 'react';
import { Boton, Modal } from '@/componentes';
import { useAbrirVideo } from './MarcoVideo';
import { PautaVideo } from './Pauta';
import css from './videos.module.css';

const terminos = 'https://seller-mx.tiktok.com/university/essay?knowledge_id=7219665592977153&lang=es-419';

export function GestionPublicacion({ enlace, videoParaPauta }: { enlace: string | null; videoParaPauta?: { id: string; titulo: string } }): ReactElement {
  const [dialogo, setDialogo] = useState<'eliminar' | 'privacidad' | 'pauta' | null>(null);
  const abrirVideo = useAbrirVideo(enlace ?? '');
  const abrirTerminos = useAbrirVideo(terminos);
  const disponible = /^https:\/\/www\.tiktok\.com\/(?:@[^/?#]+\/)?video\/[0-9]+(?:[/?#]|$)/i.test(enlace ?? '');
  const cerrar = (): void => setDialogo(null);
  const continuar = (): void => { cerrar(); abrirVideo(); };
  return <div className={css.gestionPublicacion}>
    {videoParaPauta && <Boton variante="secundario" icono="Flame" alPulsar={() => setDialogo('pauta')}>Pautar video</Boton>}
    {disponible && <Boton variante="secundario" icono="ExternalLink" alPulsar={() => setDialogo('eliminar')}>Eliminar desde TikTok</Boton>}
    <Boton variante="fantasma" icono="Eye" alPulsar={() => setDialogo('privacidad')}>Privacidad del video</Boton>
    {dialogo === 'pauta' && videoParaPauta && <PautaVideo video={{ ...videoParaPauta, enlace }} cerrar={cerrar} />}
    <Modal abierto={dialogo === 'eliminar'} titulo="Eliminar desde TikTok" alCerrar={cerrar}
      descripcion="Abre la publicación con tu cuenta de creador. En TikTok, abre las opciones del video, elige Eliminar y confirma."
      pie={<><Boton variante="fantasma" alPulsar={cerrar}>Cancelar</Boton><Boton variante="primario" iconoFinal="ExternalLink" alPulsar={continuar}>Abrir video en TikTok</Boton></>} />
    <Modal abierto={dialogo === 'privacidad'} titulo="Quién puede ver tu video" alCerrar={cerrar}
      pie={<>{disponible && <Boton variante="secundario" iconoFinal="ExternalLink" alPulsar={continuar}>Abrir video en TikTok</Boton>}<Boton variante="primario" alPulsar={cerrar}>Listo</Boton></>}>
      <p>Si promocionas productos de vendedores en TikTok Shop México, el video debe estar disponible para todos.</p>
      <p>Para otros videos, puedes elegir la audiencia en los ajustes de privacidad de la publicación en TikTok.</p>
      <Boton variante="fantasma" iconoFinal="ExternalLink" alPulsar={abrirTerminos}>Términos de TikTok Shop</Boton>
    </Modal>
  </div>;
}
