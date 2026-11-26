import { nuevoId } from '@/dominio';

export const formatosFoto = ['image/jpeg', 'image/png', 'image/webp'];
const maximoEntrada = 20 * 1024 * 1024;
const maximoEnvio = 5_000_000;

export interface FotoRespuesta {
  solicitudId: string;
  mime: string;
  base64: string;
}

/** Ajusta al marco que admite TikTok conservando la orientación y el encuadre. */
export function dimensionesFoto(ancho: number, alto: number) {
  const menor = Math.min(ancho, alto), mayor = Math.max(ancho, alto);
  const escala = Math.min(1, 1080 / menor, 1920 / mayor);
  const w = Math.round(ancho * escala), h = Math.round(alto * escala);
  if (Math.min(w, h) < 360) {
    throw new Error(menor < 360 ? 'Elige una foto de al menos 360 × 360 píxeles.'
      : 'Recorta la panorámica para que el lado corto conserve al menos 360 píxeles.');
  }
  return { ancho: w, alto: h };
}

export async function prepararFoto(archivo: File, signal: AbortSignal): Promise<FotoRespuesta> {
  if (!formatosFoto.includes(archivo.type)) throw new Error('Elige una foto JPG, PNG o WebP.');
  if (!archivo.size) throw new Error('El archivo está vacío. Elige otra foto.');
  if (archivo.size > maximoEntrada) throw new Error('Elige una foto de hasta 20 MiB.');
  const original = new Image();
  const url = URL.createObjectURL(archivo);
  const lienzo = document.createElement('canvas');
  try {
    original.src = url;
    await original.decode().catch(() => { throw new Error('No se pudo abrir esta foto. Elige otra.'); });
    signal.throwIfAborted();
    const { ancho, alto } = dimensionesFoto(original.naturalWidth, original.naturalHeight);
    lienzo.width = ancho; lienzo.height = alto;
    const contexto = lienzo.getContext('2d');
    if (!contexto) throw new Error('No se pudo preparar la foto en este dispositivo.');
    contexto.drawImage(original, 0, 0, ancho, alto);
    const codificar = (mime: string) => new Promise<Blob>((resolve, reject) => {
      lienzo.toBlob(blob => blob ? resolve(blob) : reject(new Error('No se pudo preparar la foto.')), mime, 0.88);
    });
    let resultado = await codificar(archivo.type);
    if (resultado.size > maximoEnvio) resultado = await codificar('image/webp');
    if (resultado.size > maximoEnvio) throw new Error('La foto preparada supera los 5 MB. Elige otra.');
    signal.throwIfAborted();
    const base64 = await new Promise<string>((resolve, reject) => {
      const lector = new FileReader();
      lector.onerror = () => reject(new Error('No se pudo leer la foto preparada.'));
      lector.onload = () => resolve(String(lector.result).split(',')[1]!);
      lector.readAsDataURL(resultado);
    });
    signal.throwIfAborted();
    return { solicitudId: nuevoId(), mime: resultado.type, base64 };
  } finally {
    URL.revokeObjectURL(url);
    lienzo.width = lienzo.height = 0;
  }
}
