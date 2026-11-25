import { hash } from 'node:crypto';
import huellas from './huellas-recursos.json' with {type: 'json'};

// El operador puede verificar un identificador conocido sin publicarlo en el repositorio.
export function coincideRecurso(valor, recurso) {
  return typeof valor === 'string' && hash('sha256', valor, 'hex') === huellas[recurso];
}
