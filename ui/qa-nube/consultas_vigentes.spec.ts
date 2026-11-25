import { afterEach, expect, it, vi } from 'vitest';
import { ejecutar, invalidarClaves, suscribirEntrada, vaciarAlmacen } from '../src/datos/almacen';
import { consultar } from '../src/datos/consultas';
import { dom } from '../src/datos/dominio';
import { reiniciarEventos } from '../src/datos/eventos';
import { claveCache } from '../src/datos/rutas';
import { fijarTransporte, type Lectura, type Transporte } from '../src/datos/transporte';

function respuesta(datos: unknown): Lectura {
  return { datos, fuente: 'hub', copia_at: null, con_cambios_pendientes: false };
}

afterEach(async () => {
  await reiniciarEventos();
  vaciarAlmacen();
  fijarTransporte(null);
  vi.restoreAllMocks();
});

it('descarta los metadatos de una lectura invalidada sin consumidores', async () => {
  let resolver!: (r: Lectura) => void;
  const leer = vi.fn(() => new Promise<Lectura>(resolve => { resolver = resolve; }));
  fijarTransporte({ leer } as unknown as Transporte);
  const registrar = vi.spyOn(dom.registroImagenes, 'registrar').mockImplementation(() => {});
  const lectura = ejecutar('productos', {});
  await Promise.resolve();
  invalidarClaves(['productos']);
  resolver(respuesta({ items: [], meta_imagenes: {} }));
  await lectura;
  expect(registrar).not.toHaveBeenCalled();
});

it('el lector imperativo repite la lectura invalidada antes de devolver los datos', async () => {
  let resolver!: (r: Lectura) => void;
  const leer = vi.fn()
    .mockImplementationOnce(() => new Promise<Lectura>(resolve => { resolver = resolve; }))
    .mockResolvedValue(respuesta({ items: ['actual'] }));
  fijarTransporte({ leer, conectarEventos: () => () => {} } as unknown as Transporte);
  const desuscribir = suscribirEntrada(claveCache('productos', {}), () => {});
  try {
    const lectura = consultar('productos', {});
    await Promise.resolve();
    invalidarClaves(['productos']);
    resolver(respuesta({ items: ['anterior'] }));
    expect(await lectura).toEqual({ items: ['actual'] });
    expect(leer).toHaveBeenCalledTimes(2);
  } finally {
    desuscribir();
  }
});
