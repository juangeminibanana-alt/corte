import { crearGateway } from './gateway.mjs';
import { obtenerSesionCorte, transporteFrioDe } from './sandbox.mjs';
import { perfilExplicito, entornoRuntime, motivoConfiguracion, registrarEtapa } from './wif.mjs';

export function crearEntrada({env = process.env, obtenerSesion = obtenerSesionCorte, informar = registrarEtapa, conectar} = {}) {
  let entrada = {};
  try {
    entrada = entornoRuntime(env);
  } catch (error) {
    // Incluye los fallos de arranque que cierran el gateway antes de resolver la sesión.
    if (perfilExplicito(env)) informar({fase:'configuracion', razon:motivoConfiguracion(error)});
  }
  return crearGateway({obtenerSesion, transporteFrio:transporteFrioDe, env:entrada, conectar});
}

export default crearEntrada();
