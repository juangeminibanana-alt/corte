import { entero, instante, listaDe, numeroONulo, registro, solicitarDocumento, texto, textoONulo } from './apiEstudio';

export const objetivos = {
  equilibrado: 'Equilibrar ventas y muestras',
  ventas: 'Priorizar comisiones',
  muestras: 'Cubrir muestras pendientes',
} as const;
export type Objetivo = keyof typeof objetivos;
export type Guion = { gancho: string; tomas: string[]; texto: string; descripcion: string };
export type PrendaIA = {
  producto_id: string; nombre: string; imagen: string | null; motivo: string; tipo: 'venta' | 'muestra';
  evidencia: { pedidos: number | null; unidades: number | null; comision_estimada_centavos: number | null;
    comision_liquidada_centavos: number | null; videos: number | null; fecha_limite_at: number | null };
  guion: Guion; grabada: boolean;
};
export type PlanIA = {
  id: string; revision: number; creado_at: number; actualizado_at: number; estado: 'borrador' | 'aprobado';
  minutos: number; objetivo: Objetivo; periodo_dias: number; motor: 'reglas' | 'gemini'; disponibles: number;
  propuestas: PrendaIA[]; alternativas: PrendaIA[]; historial: { accion: string; fecha: number; producto_id?: string }[];
};
export type NuevoPlan = { minutos: number; objetivo: Objetivo; cantidad: number; producto_id?: string; enfoque?: string };
export type RutinaIA = {
  activa: boolean; hora_local: string; minutos: number; objetivo: Objetivo; cantidad: number; revision: number;
  zona_horaria: string; ultimo_plan_id: string | null; ultima_fecha: string | null;
};
export type CambioPlan =
  | { accion: 'editar'; producto_id: string; guion: Guion }
  | { accion: 'sustituir'; producto_id: string; reemplazo_id: string }
  | { accion: 'aprobar' }
  | { accion: 'grabada'; producto_id: string };

export type ResultadoIA = {
  producto_id: string; estado: 'sin_publicar' | 'programada' | 'en_revision' | 'cancelada' | 'fallida' | 'en_curso' | 'completo';
  video_id: string | null; desde_at: number | null; hasta_at: number | null;
  pedidos: number | null; comision_estimada_centavos: number | null; comision_liquidada_centavos: number | null;
};

export class ErrorEstudio extends Error {
  constructor(public readonly estado: number, mensaje: string) { super(mensaje); }
}
const base = '/api/ia/planes';
function esObjetivo(v: unknown): v is Objetivo {
  return texto(v) && Object.hasOwn(objetivos, v);
}
function esGuion(v: unknown): v is Guion {
  return registro(v) && texto(v.gancho) && texto(v.texto) && texto(v.descripcion) && listaDe(v.tomas, texto);
}
function esPrenda(v: unknown): v is PrendaIA {
  if (!registro(v) || !registro(v.evidencia)) return false;
  const e = v.evidencia;
  return texto(v.producto_id) && texto(v.nombre) && textoONulo(v.imagen) && texto(v.motivo)
    && (v.tipo === 'venta' || v.tipo === 'muestra') && typeof v.grabada === 'boolean' && esGuion(v.guion)
    && numeroONulo(e.pedidos) && numeroONulo(e.unidades) && numeroONulo(e.videos)
    && numeroONulo(e.comision_estimada_centavos) && numeroONulo(e.comision_liquidada_centavos)
    && (e.fecha_limite_at === null || instante(e.fecha_limite_at));
}
function esPlan(v: unknown): v is PlanIA {
  return registro(v) && texto(v.id) && entero(v.revision) && instante(v.creado_at) && instante(v.actualizado_at)
    && (v.estado === 'aprobado' || v.estado === 'borrador') && esObjetivo(v.objetivo)
    && (v.motor === 'gemini' || v.motor === 'reglas') && entero(v.minutos) && entero(v.periodo_dias)
    && entero(v.disponibles) && listaDe(v.propuestas, esPrenda) && listaDe(v.alternativas, esPrenda)
    && Array.isArray(v.historial) && v.historial.every(h => registro(h) && texto(h.accion) && instante(h.fecha));
}
function esRutina(v: unknown): v is RutinaIA {
  return registro(v) && typeof v.activa === 'boolean' && texto(v.hora_local) && texto(v.zona_horaria)
    && entero(v.revision) && entero(v.minutos) && entero(v.cantidad) && esObjetivo(v.objetivo)
    && textoONulo(v.ultimo_plan_id) && textoONulo(v.ultima_fecha);
}
const estadosResultado = new Set(['sin_publicar', 'programada', 'en_revision', 'cancelada', 'fallida', 'en_curso', 'completo']);
function esResultado(v: unknown): v is ResultadoIA {
  return registro(v) && texto(v.producto_id) && texto(v.estado) && estadosResultado.has(v.estado)
    && textoONulo(v.video_id) && (v.desde_at === null || instante(v.desde_at)) && (v.hasta_at === null || instante(v.hasta_at))
    && numeroONulo(v.pedidos) && numeroONulo(v.comision_estimada_centavos) && numeroONulo(v.comision_liquidada_centavos);
}
const fallo = (estado: number, _codigo: string, mensaje: string) => new ErrorEstudio(estado, mensaje);
export async function cuentaIA(): Promise<string> {
  const { cache_scope } = await solicitarDocumento('/api/cloud/revision', undefined, undefined, registro, fallo);
  if (!texto(cache_scope) || !/^[a-f0-9]{64}$/.test(cache_scope)) throw new ErrorEstudio(401, 'Conecta tu cuenta en Ajustes para abrir el estudio.');
  return cache_scope;
}
export async function listarPlanes(scope: string, antes?: string) {
  const ruta = base + (antes ? '?antes=' + encodeURIComponent(antes) : '');
  const datos = await solicitarDocumento(ruta, scope, undefined, registro, fallo);
  if (!listaDe(datos.planes, esPlan) || !(datos.siguiente === undefined || textoONulo(datos.siguiente))) {
    throw new ErrorEstudio(502, 'No pudimos leer tus planes. Vuelve a intentarlo.');
  }
  return { planes: datos.planes, siguiente: datos.siguiente ?? null };
}
export const leerPlan = (scope: string, id: string) =>
  solicitarDocumento(base + '/' + encodeURIComponent(id), scope, undefined, (v): v is PlanIA => esPlan(v) && v.id === id, fallo);
export const crearPlan = (scope: string, solicitud_id: string, datos: NuevoPlan) =>
  solicitarDocumento(base, scope, { solicitud_id, ...datos }, esPlan, fallo);
export const cambiarPlan = (scope: string, plan: PlanIA, solicitud_id: string, cambio: CambioPlan) =>
  solicitarDocumento(base + '/' + encodeURIComponent(plan.id), scope, { solicitud_id, revision: plan.revision, ...cambio },
    (v): v is PlanIA => esPlan(v) && v.id === plan.id, fallo);
export const leerRutina = (scope: string) => solicitarDocumento(base + '/rutina', scope, undefined, esRutina, fallo);
export const guardarRutina = (scope: string, datos: Pick<RutinaIA, 'activa' | 'hora_local' | 'minutos' | 'cantidad' | 'objetivo' | 'revision'>) =>
  solicitarDocumento(base + '/rutina', scope, datos, esRutina, fallo);
export async function resultadosPlan(scope: string, id: string, dias: 7 | 14): Promise<ResultadoIA[]> {
  const ruta = base + '/' + encodeURIComponent(id) + '/resultados?dias=' + dias;
  const datos = await solicitarDocumento(ruta, scope, undefined, registro, fallo);
  if (!listaDe(datos.items, esResultado)) throw new ErrorEstudio(502, 'No pudimos leer los resultados del plan.');
  return datos.items;
}
export const errorLegible = (e: unknown) => e instanceof TypeError ? 'No se pudo conectar con CUTGC. Revisa tu conexión y vuelve a intentarlo.' : e instanceof Error ? e.message : 'No pudimos completar la operación.';
export const fecha = (segundos: number) => new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Mexico_City' }).format(segundos * 1000);
export const pesos = (centavos: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(centavos / 100);
