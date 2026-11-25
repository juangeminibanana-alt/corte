import { Activity, createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ErrorHub } from '../src/datos/errores';
import { EnvioPublicacion } from '../src/pantallas/videos/publicar/envio';
import { PantallaPublicar } from '../src/pantallas/videos/publicar/PantallaPublicar';

const servidor = vi.hoisted(() => ({
  obtenerCuenta: vi.fn(), subirArchivo: vi.fn(), pedir: vi.fn(),
}));
vi.mock('../src/pantallas/videos/publicar/servicio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/pantallas/videos/publicar/servicio')>(), ...servidor,
}));
const fila = { product_id: '12345', titulo: 'Chamarra de prueba', titulo_corto: 'Chamarra de prueba', unidades: 1, pedidos_validos: 1 };
vi.mock('@/datos', async original => ({
  ...await original<typeof import('../src/datos')>(),
  useConsulta: (clave: string) => ({ datos: clave === 'productos' ? { items: [fila] } : clave === 'muestras' ? { items: [] } : null }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('muestra el archivo elegido antes del envío y libera cada vista previa al cambiar o salir', async () => {
  window.location.hash = '#/videos/publicar';
  servidor.obtenerCuenta.mockResolvedValue({ scope: '1'.repeat(64), permitida: true });
  servidor.pedir.mockResolvedValue({ items: [] });
  const crear = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:ensayo/a').mockReturnValueOnce('blob:ensayo/b');
  const liberar = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    const { unmount } = render(createElement(PantallaPublicar));
    const selector = await screen.findByLabelText('Archivo de video');
    for (const nombre of ['a', 'b']) {
      const archivo = new File(['contenido de prueba'], nombre + '.mp4', { type: 'video/mp4' });
      fireEvent.change(selector, { target: { files: [archivo] } });
      const previa = screen.getByLabelText('Vista previa del video seleccionado') as HTMLVideoElement;
      expect(previa.controls).toBe(true);
      expect(previa.getAttribute('src')).toBe('blob:ensayo/' + nombre);
    }
    expect(liberar).toHaveBeenCalledWith('blob:ensayo/a');
    unmount();
    expect(liberar).toHaveBeenCalledWith('blob:ensayo/b');
    expect(servidor.subirArchivo).not.toHaveBeenCalled();
  } finally {
    crear.mockRestore();
    liberar.mockRestore();
  }
});

it('abre el guion aprobado de la misma cuenta y asocia su publicación solo al confirmar', async () => {
  const id = '423886f1-0987-4512-babc-cc0000000001';
  const scope = 'a'.repeat(64);
  const descripcion = 'Guion aprobado de prueba';
  window.location.hash = '#/videos/publicar?producto=12345&plan=' + id;
  servidor.obtenerCuenta.mockResolvedValue({ scope, permitida: true });
  servidor.subirArchivo.mockResolvedValue('archivo-prueba');
  servidor.pedir.mockImplementation(async (ruta: string, _scope: string, cuerpo?: object) => {
    if (ruta === '/api/ia/planes/' + id) return { id, estado: 'aprobado', propuestas: [{ producto_id: '12345', guion: { descripcion } }] };
    return cuerpo ? { video_id: '5566' } : { items: [] };
  });
  try {
    render(createElement(PantallaPublicar));
    const texto = await screen.findByDisplayValue(descripcion);
    expect((screen.getByLabelText('Producto') as HTMLSelectElement).disabled).toBe(true);
    expect(servidor.pedir).toHaveBeenCalledWith('/api/ia/planes/' + id, scope);
    fireEvent.change(texto, { target: { value: 'Texto editado al publicar' } });
    fireEvent.change(screen.getByLabelText('Archivo de video'), { target: { files: [new File(['video'], 'video.mp4', { type: 'video/mp4' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar publicación' }));
    expect(servidor.subirArchivo).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar publicación' }));
    await waitFor(() => expect(servidor.pedir).toHaveBeenCalledWith('/api/publicaciones/shop/publicar', scope, expect.objectContaining({
      plan_ia_id: id, product_id: '12345', titulo: 'Texto editado al publicar', confirmar: true,
    })));
  } finally { window.location.hash = ''; }
});

it('un plan sin aprobación no habilita la carga de archivos', async () => {
  const id = '423886f1-0987-4512-babc-cc0000000009';
  window.location.hash = '#/videos/publicar?producto=12345&plan=' + id;
  servidor.obtenerCuenta.mockResolvedValue({ scope: 'c'.repeat(64), permitida: true });
  servidor.pedir.mockImplementation(async (ruta: string) => ruta.includes('/ia/planes/') ? { id, estado: 'borrador', propuestas: [] } : { items: [] });
  try {
    render(createElement(PantallaPublicar));
    expect(await screen.findByText(/Aprueba esta prenda/)).toBeTruthy();
    expect(screen.queryByLabelText('Archivo de video')).toBeNull();
  } finally { window.location.hash = ''; }
});

it('revisar y volver a editar no carga ni publica. Confirmar programa el archivo en la cuenta elegida', async () => {
  const scope = 'e'.repeat(64);
  servidor.obtenerCuenta.mockResolvedValue({ scope, permitida: true });
  servidor.subirArchivo.mockResolvedValue('archivo-prueba');
  servidor.pedir.mockImplementation(async (_ruta: string, _scope: string, cuerpo?: object) => cuerpo ? { estado: 'programada' } : { items: [] });
  render(createElement(PantallaPublicar));
  fireEvent.change(await screen.findByLabelText('Producto'), { target: { value: fila.product_id } });
  const file = new File(['video sintetico'], 'chamarra.mp4', { type: 'video/mp4' });
  fireEvent.change(screen.getByLabelText('Archivo de video'), { target: { files: [file] } });
  fireEvent.click(screen.getByLabelText('Programar para después'));
  const fecha = new Date(); fecha.setFullYear(fecha.getFullYear() + 1);
  fireEvent.change(screen.getByLabelText('Fecha y hora de este dispositivo'), { target: { value: fecha.getFullYear() + '-12-15T18:30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar programación' }));
  expect(await screen.findByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a editar' }));
  expect(servidor.subirArchivo).not.toHaveBeenCalled();
  expect(servidor.pedir.mock.calls.filter(c => c[2])).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar programación' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar programación' }));
  await waitFor(() => expect(screen.getByText('El video quedó programado.')).toBeTruthy());
  expect(servidor.subirArchivo).toHaveBeenCalledTimes(1);
  expect(servidor.pedir.mock.calls.filter(c => c[2])).toEqual([['/api/publicaciones/shop/agenda', scope, expect.objectContaining({
    file_id: 'archivo-prueba', product_id: '12345', titulo_ancla: 'Chamarra de prueba', confirmar: true, programada_at: expect.any(Number),
  })]]);
});

async function elegirYConfirmar() {
  fireEvent.change(await screen.findByLabelText('Producto'), { target: { value: fila.product_id } });
  fireEvent.change(screen.getByLabelText('Archivo de video'), { target: { files: [new File(['video'], 'video.mp4')] } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar publicación' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar publicación' }));
}

it('interrumpe la carga al ocultar Activity y permite confirmar de nuevo tras volver', async () => {
  let completar!: (id: string) => void;
  servidor.obtenerCuenta.mockResolvedValue({ scope: '7'.repeat(64), permitida: true });
  servidor.subirArchivo.mockImplementationOnce(() => new Promise<string>(resolve => { completar = resolve; })).mockResolvedValue('archivo-dos');
  servidor.pedir.mockImplementation(async (_ruta: string, _scope: string, cuerpo?: object) => cuerpo ? { video_id: '5566' } : { items: [] });
  const vista = (mode: 'visible' | 'hidden') => createElement(Activity, { mode }, createElement(PantallaPublicar));
  const { rerender } = render(vista('visible'));
  await elegirYConfirmar();
  await screen.findByText(/Subiendo video/);
  rerender(vista('hidden'));
  await act(async () => completar('archivo-uno'));
  rerender(vista('visible'));
  expect(await screen.findByText(/Se interrumpió la carga/)).toBeTruthy();
  expect(servidor.pedir.mock.calls.filter(c => c[2])).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar publicación' }));
  const confirmar = await screen.findByRole('button', { name: 'Confirmar publicación' });
  fireEvent.click(confirmar); fireEvent.click(confirmar);
  expect(await screen.findByText('TikTok Shop aceptó el envío.')).toBeTruthy();
  expect(servidor.pedir.mock.calls.filter(c => c[2])).toHaveLength(1);
  expect(servidor.subirArchivo).toHaveBeenCalledTimes(2);
});

it('preserva la incertidumbre al reabrir tras perder la respuesta y la separa por cuenta', async () => {
  const scope = '8'.repeat(64), otra = '9'.repeat(64);
  servidor.obtenerCuenta.mockResolvedValue({ scope, permitida: true });
  servidor.subirArchivo.mockResolvedValue('prueba-privada');
  servidor.pedir.mockImplementation(async (_ruta: string, _scope: string, cuerpo?: object) => {
    if (cuerpo) throw new Error('Se perdió la conexión.');
    return { items: [] };
  });
  const primera = render(createElement(PantallaPublicar));
  await elegirYConfirmar();
  await screen.findByRole('button', {name: 'Ya revisé el resultado'});
  const clave = 'cutgc.publicacion.v1.' + scope;
  expect(localStorage.getItem(clave)).toBe('revisar');
  primera.unmount();
  servidor.obtenerCuenta.mockResolvedValue({ scope: otra, permitida: true });
  const segunda = render(createElement(PantallaPublicar));
  expect(await screen.findByLabelText('Archivo de video')).toBeTruthy();
  segunda.unmount();
  servidor.obtenerCuenta.mockResolvedValue({ scope, permitida: true });
  render(createElement(PantallaPublicar));
  fireEvent.click(await screen.findByRole('button', {name: 'Ya revisé el resultado'}));
  expect(screen.getByLabelText('Archivo de video')).toBeTruthy();
  expect(servidor.subirArchivo).toHaveBeenCalledTimes(1);
  expect(servidor.pedir.mock.calls.filter(c => c[2])).toHaveLength(1);
  expect(localStorage.getItem(clave)).toBeNull();
});

it('lleva a la sección de ajustes existente cuando falta permiso', async () => {
  servidor.obtenerCuenta.mockResolvedValue({ scope: '6'.repeat(64), permitida: false });
  servidor.pedir.mockResolvedValue({ items: [] });
  render(createElement(PantallaPublicar));
  const enlace = await screen.findByRole('link', {name: 'Abrir conexión y ajustes'});
  expect(enlace.getAttribute('href')).toBe('#/ajustes/tiktok');
  expect((screen.getByRole('button', {name: 'Revisar publicación'}) as HTMLButtonElement).disabled).toBe(true);
});

it('repite un intento incierto con el mismo file_id y cuerpo, sin volver a subir los bytes', async () => {
  servidor.obtenerCuenta.mockResolvedValue({ scope: '4'.repeat(64), permitida: true });
  servidor.subirArchivo.mockResolvedValue('archivo-unico');
  const aceptados = new Map<string, string>();
  let perderAcuse = true;
  servidor.pedir.mockImplementation(async (_ruta: string, _scope: string, cuerpo?: { file_id: string }) => {
    if (!cuerpo) return { items: [] };
    aceptados.set(cuerpo.file_id, '5566');
    if (perderAcuse) { perderAcuse = false; return { fallo: 'acuse inválido' }; }
    return {video_id: aceptados.get(cuerpo.file_id)};
  });
  render(createElement(PantallaPublicar));
  await elegirYConfirmar();
  fireEvent.click(await screen.findByRole('button', {name: 'Reintentar con el mismo archivo cargado'}));
  expect(await screen.findByText('TikTok Shop aceptó el envío.')).toBeTruthy();
  expect(servidor.subirArchivo).toHaveBeenCalledTimes(1);
  const peticiones = servidor.pedir.mock.calls.filter(c => c[2]);
  expect(peticiones).toHaveLength(2);
  expect(peticiones[1]).toEqual(peticiones[0]);
  expect(aceptados.size).toBe(1);
});

it('conserva la cita ante un acuse de cancelación inválido y relee el estado de la agenda', async () => {
  const cita = {id: 'cita123', titulo_ancla: 'Abrigo de prueba', estado: 'programada', programada_at: 1900000000};
  servidor.obtenerCuenta.mockResolvedValue({scope: '2'.repeat(64), permitida: true});
  servidor.pedir.mockImplementation(async (ruta: string) => {
    if (ruta.endsWith('/cancelar')) return { ...cita, id: 'otra', estado: 'cancelada' };
    return { items: [cita] };
  });
  render(createElement(PantallaPublicar));
  fireEvent.click(await screen.findByRole('button', {name: 'Cancelar programación'}));
  const confirmar = within(await screen.findByRole('dialog')).getByRole('button', {name: 'Cancelar programación'});
  fireEvent.click(confirmar); fireEvent.click(confirmar);
  expect(await screen.findByText(/CUTGC no confirmó la cancelación/)).toBeTruthy();
  expect(servidor.pedir.mock.calls.filter(([ruta]) => ruta.endsWith('/cancelar'))).toHaveLength(1);
  expect(screen.getByText('Abrigo de prueba')).toBeTruthy();
  cita.estado = 'cancelada';
  fireEvent.click(screen.getByRole('button', {name: 'Actualizar agenda'}));
  expect(await screen.findByText(/· Cancelada/)).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('button', {name: 'Cancelar programación'})).toBeNull());
});

it('permite corregir un rechazo de validación sin perder el producto ni volver a subir el archivo', async () => {
  const scope = '3'.repeat(64);
  servidor.obtenerCuenta.mockResolvedValue({scope, permitida: true});
  servidor.subirArchivo.mockResolvedValue('file-unico');
  servidor.pedir.mockImplementation(async (_ruta: string, _scope: string, cuerpo?: {titulo: string}) => {
    if (!cuerpo) return {items: []};
    if (!cuerpo.titulo) throw new ErrorHub('parametros_invalidos', 'Revisa el título del video.', 422);
    return {video_id: '5566'};
  });
  render(createElement(PantallaPublicar));
  await elegirYConfirmar();
  expect(await screen.findByText('Revisa el título del video.')).toBeTruthy();
  expect(localStorage.getItem('cutgc.publicacion.v1.' + scope)).toBeNull();
  fireEvent.change(screen.getByLabelText('Descripción'), {target: {value: 'Descripción corregida'}});
  fireEvent.click(screen.getByRole('button', {name: 'Revisar publicación'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Confirmar publicación'}));
  expect(await screen.findByText('TikTok Shop aceptó el envío.')).toBeTruthy();
  expect(servidor.subirArchivo).toHaveBeenCalledTimes(1);
  const peticiones = servidor.pedir.mock.calls.filter(c => c[2]);
  expect(peticiones.map(c => c[2].file_id)).toEqual(['file-unico', 'file-unico']);
});

it('retiene el marcador por cuenta en esta ejecución si el navegador bloquea localStorage', async () => {
  const scope = '1'.repeat(64);
  const guardar = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('bloqueado'); });
  try {
    const original = new EnvioPublicacion(scope);
    servidor.subirArchivo.mockResolvedValue('unico');
    servidor.pedir.mockRejectedValue(new Error('sin respuesta'));
    await original.enviar({archivo: new File(['prueba'], 'video.mp4'), seleccion: null, producto: '123', etiqueta: 'Abrigo', descripcion: '', ia: false});
    expect(guardar).toHaveBeenCalled();
    expect(new EnvioPublicacion(scope).leer()).toEqual({fase: 'revisar'});
    expect(new EnvioPublicacion('0'.repeat(64)).leer()).toEqual({fase: 'edicion'});
    original.terminar();
  } finally { guardar.mockRestore(); }
});

it('restaura el acuse en su entrada y abre un borrador al iniciar una publicación con otra prenda', async () => {
  const scope = '5'.repeat(64);
  servidor.obtenerCuenta.mockResolvedValue({ scope, permitida: true });
  servidor.subirArchivo.mockResolvedValue('archivo-uno');
  servidor.pedir.mockImplementation(async (_ruta: string, _scope: string, cuerpo?: object) => cuerpo ? { video_id: '5566' } : { items: [] });
  window.history.replaceState(null, '', '#/videos/publicar?producto=12345');
  try {
    const a = render(createElement(PantallaPublicar));
    await elegirYConfirmar();
    await screen.findByText('TikTok Shop aceptó el envío.');
    const estadoA = window.history.state;
    a.unmount();
    window.history.pushState(null, '', '#/videos/publicar?producto=200');
    const b = render(createElement(PantallaPublicar));
    expect(await screen.findByLabelText('Archivo de video')).toBeTruthy();
    expect(screen.queryByText('TikTok Shop aceptó el envío.')).toBeNull();
    b.unmount();
    window.history.replaceState(estadoA, '', '#/videos/publicar?producto=12345');
    render(createElement(PantallaPublicar));
    expect(await screen.findByText('TikTok Shop aceptó el envío.')).toBeTruthy();
    expect(servidor.subirArchivo).toHaveBeenCalledTimes(1);
  } finally { window.history.replaceState(null, '', '#/inicio'); }
});

it('un acuse tardío al navegar a otra prenda tampoco suplanta su formulario', async () => {
  const scope = 'b'.repeat(64);
  let aceptar!: (r: object) => void;
  servidor.obtenerCuenta.mockResolvedValue({scope, permitida: true});
  servidor.subirArchivo.mockResolvedValue('archivo-uno');
  servidor.pedir.mockImplementation(async (_ruta: string, _scope: string, cuerpo?: object) =>
    cuerpo ? new Promise(r => { aceptar = r; }) : {items: []});
  window.history.replaceState(null, '', '#/videos/publicar?producto=12345');
  try {
    const a = render(createElement(PantallaPublicar));
    await elegirYConfirmar();
    await screen.findByText('Enviando a TikTok Shop…');
    a.unmount();
    window.history.pushState(null, '', '#/videos/publicar?producto=200');
    render(createElement(PantallaPublicar));
    await screen.findByText('Enviando a TikTok Shop…');
    await act(async () => aceptar({video_id: '5566'}));
    expect(await screen.findByLabelText('Archivo de video')).toBeTruthy();
    expect(screen.queryByText('TikTok Shop aceptó el envío.')).toBeNull();
    expect(servidor.pedir.mock.calls.filter(c => c[2])).toHaveLength(1);
  } finally { window.history.replaceState(null, '', '#/inicio'); }
});
