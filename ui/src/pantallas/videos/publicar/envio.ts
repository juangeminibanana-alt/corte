import { almacen } from '../../../app/entorno';
import { nuevoId } from '../../../dominio/texto';
import { ErrorHub } from '../../../datos/errores';
import { BASE, pedir, subirArchivo } from './servicio';

type Recibo = 'aceptada' | 'programada' | 'revisar';
const recibosEnMemoria = new Map<string, string>();
export type EstadoEnvio =
  | { fase: 'edicion'; error?: string }
  | { fase: 'cargando'; progreso: number }
  | { fase: 'enviando'; programar: boolean }
  | { fase: 'aceptada'; videoId?: string }
  | { fase: 'programada' }
  | { fase: 'revisar'; error?: string; puedeReintentar?: boolean };

export interface EnvioConfirmado {
  archivo: File;
  seleccion: string | null;
  producto: string;
  etiqueta: string;
  descripcion: string;
  ia: boolean;
  programadaAt?: number;
  planId?: string;
}

function mensaje(e: unknown): string {
  return e instanceof Error ? e.message : 'No pudimos contactar con CUTGC.';
}

/** Una operación por cuenta. La vista puede perder sus efectos al abrir otra aplicación. */
export class EnvioPublicacion {
  private estado: EstadoEnvio;
  private readonly clave: string;
  private readonly oyentes = new Set<() => void>();
  private carga: AbortController | null = null;
  private pendiente: { ruta: string; programar: boolean; cuerpo: Record<string, unknown> } | null = null;
  private archivoCargado: { archivo: File; id: string } | null = null;

  constructor(private readonly scope: string, private readonly entrada = '', explicita = false) {
    this.clave = 'cutgc.publicacion.v1.' + scope;
    const guardado = almacen.leer(this.clave) ?? recibosEnMemoria.get(this.clave) ?? '';
    const [recibo, origen] = guardado.split('@');
    if (recibo === 'revisar') this.estado = { fase: 'revisar' };
    else if ((recibo === 'aceptada' || recibo === 'programada') && (!explicita || origen === entrada)) {
      this.estado = { fase: recibo };
    } else this.estado = { fase: 'edicion' };
  }

  readonly leer = () => this.estado;
  readonly suscribir = (oyente: () => void) => {
    this.oyentes.add(oyente);
    return () => { this.oyentes.delete(oyente); };
  };

  private mostrar(estado: EstadoEnvio): void {
    this.estado = estado;
    for (const fn of this.oyentes) fn();
  }

  private guardar(recibo: Recibo): void {
    // No persistir la descripción, el nombre del archivo, su handle nativo ni el file_id.
    const valor = recibo === 'revisar' ? recibo : recibo + '@' + this.entrada;
    recibosEnMemoria.set(this.clave, valor);
    almacen.escribir(this.clave, valor);
  }

  cambiarArchivo(): void {
    if (this.estado.fase !== 'edicion') return;
    this.archivoCargado = null;
    this.mostrar({ fase: 'edicion' });
  }

  cancelarCarga(): void {
    if (this.estado.fase !== 'cargando') return;
    this.carga?.abort();
    this.carga = null;
    this.mostrar({ fase: 'edicion', error: 'Se interrumpió la carga. Puedes volver a revisar el video.' });
  }

  terminar(): void {
    if (this.estado.fase === 'cargando' || this.estado.fase === 'enviando') return;
    this.archivoCargado = null;
    this.pendiente = null;
    recibosEnMemoria.delete(this.clave);
    almacen.borrar(this.clave);
    this.mostrar({ fase: 'edicion' });
  }

  async enviar(solicitud: EnvioConfirmado): Promise<void> {
    if (this.estado.fase !== 'edicion') return;
    const carga = new AbortController();
    this.carga = carga;
    this.mostrar({ fase: 'cargando', progreso: 0 });
    const programar = solicitud.programadaAt !== undefined;
    try {
      if (this.archivoCargado?.archivo !== solicitud.archivo) {
        const id = await subirArchivo(solicitud.archivo, solicitud.seleccion, this.scope, progreso => {
          if (!carga.signal.aborted) this.mostrar({ fase: 'cargando', progreso });
        }, carga.signal);
        if (carga.signal.aborted) return;
        this.archivoCargado = { archivo: solicitud.archivo, id };
      }
      if (solicitud.programadaAt !== undefined && solicitud.programadaAt <= Math.floor(Date.now() / 1000)) {
        throw new Error('La hora elegida ya pasó. Elige otra hora para el archivo cargado.');
      }
      this.pendiente = {
        ruta: BASE + (programar ? '/agenda' : '/publicar'), programar,
        cuerpo: {
          file_id: this.archivoCargado.id, product_id: solicitud.producto, titulo_ancla: solicitud.etiqueta,
          titulo: solicitud.descripcion, is_ai_generated: solicitud.ia, confirmar: true,
          ...(programar ? { programada_at: solicitud.programadaAt } : {}),
          ...(solicitud.planId ? { plan_ia_id: solicitud.planId } : {}),
        },
      };
      await this.despachar(false);
    } catch (e) {
      if (!carga.signal.aborted) this.mostrar({ fase: 'edicion', error: mensaje(e) });
    } finally {
      if (this.carga === carga) this.carga = null;
    }
  }

  async reintentar(): Promise<void> {
    if (this.estado.fase === 'revisar' && this.pendiente) await this.despachar(true);
  }

  private async despachar(repetido: boolean): Promise<void> {
    const intento = this.pendiente;
    if (!intento) return;
    this.guardar('revisar');
    this.mostrar({ fase: 'enviando', programar: intento.programar });
    try {
      // La reserva del servidor deduplica únicamente el mismo file_id y cuerpo.
      const r = await pedir(intento.ruta, this.scope, intento.cuerpo);
      if (intento.programar && r.estado === 'programada') {
        this.guardar('programada');
        this.mostrar({ fase: 'programada' });
      } else if (typeof r.video_id === 'string' && /^\d{1,25}$/.test(r.video_id) && (!intento.programar || r.estado === 'aceptada')) {
        this.guardar('aceptada');
        this.mostrar({ fase: 'aceptada', videoId: r.video_id });
      } else if (intento.programar && ['enviando', 'cancelada', 'fallida', 'por_verificar'].includes(String(r.estado))) {
        this.pendiente = null;
        this.mostrar({ fase: 'revisar', error: 'Esta programación ya figura en tu agenda. Consulta allí su estado actual.' });
      } else {
        throw new Error('El servidor no confirmó el envío.');
      }
      this.pendiente = null;
      this.archivoCargado = null;
    } catch (e) {
      if (!repetido && e instanceof ErrorHub && e.codigo === 'parametros_invalidos' && [400, 422].includes(e.http)) {
        // Validación del sobre en CUTGC antes del despacho al proveedor.
        // Tras un intento incierto, un rechazo posterior no acredita qué ocurrió en el primer envío.
        this.pendiente = null;
        recibosEnMemoria.delete(this.clave);
        almacen.borrar(this.clave);
        this.mostrar({ fase: 'edicion', error: e.mensaje });
        return;
      }
      this.archivoCargado = null;
      this.mostrar({ fase: 'revisar', error: mensaje(e), puedeReintentar: true });
    }
  }
}

let actual: { scope: string; entrada: string; envio: EnvioPublicacion } | null = null;

/** El historial conserva este identificador opaco en una recarga. Un enlace a otra prenda abre una entrada nueva. */
export function envioDeCuenta(scope: string, explicita: boolean): EnvioPublicacion {
  const historial = window.history;
  let entrada: unknown = historial.state?.cutgcEntradaPublicacion;
  if (typeof entrada !== 'string') {
    entrada = nuevoId();
    historial.replaceState({ ...historial.state, cutgcEntradaPublicacion: entrada }, '');
  }
  const id = String(entrada);
  if (actual?.scope === scope) {
    const fase = actual.envio.leer().fase;
    if (actual.entrada === id || fase === 'revisar' || fase === 'enviando' || fase === 'cargando') return actual.envio;
  }
  actual = { scope, entrada: id, envio: new EnvioPublicacion(scope, id, explicita) };
  return actual.envio;
}
