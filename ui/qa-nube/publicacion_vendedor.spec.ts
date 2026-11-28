import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublicacionVendedor } from '../src/pantallas/productos/PublicacionVendedor';

const leer = vi.hoisted(() => vi.fn());
vi.mock('../src/nube/servicio', () => ({ fetchCorte: leer }));
afterEach(() => { cleanup(); leer.mockReset(); });
const id = '8100';
const foto = '/img/e/8100-123456789abcdef0?v=0';
const producto = { producto_id: id, estado: 'disponible', consultado_at: 1710000000,
  descripcion: 'Camisa de lino', opciones_venta: [{ nombre: 'Tallas', valores: ['M', 'L'] }],
  variantes_venta: [{ opciones: { Color: 'Azul', Talla: 'M' }, sku_id: 'SKU1', stock_declarado: 0 }],
  fotos: [{ tipo: 'variante', etiqueta: 'Azul', url: foto }] };

it('recupera el producto al abrir su ficha y muestra fotos, tallas y variantes declaradas por el vendedor', async () => {
  leer.mockResolvedValueOnce(Response.json(producto));
  render(createElement(PublicacionVendedor, { id }));
  expect(await screen.findByText('Camisa de lino')).toBeTruthy();
  expect(screen.getByText('M, L')).toBeTruthy();
  expect(screen.getByText('0')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Azul · 1'}));
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(screen.getAllByRole('img', { hidden: true }).every(img => img.getAttribute('src') === foto)).toBe(true);
  expect(leer.mock.calls[0]?.[0]).toBe('/api/productos/8100/vendedor');
});

it('un cambio de ID nunca atribuye una ficha distinta y permite reintentar una lectura rechazada', async () => {
  leer.mockResolvedValueOnce(Response.json({...producto, producto_id:'otro'}))
    .mockResolvedValueOnce(Response.json(producto));
  render(createElement(PublicacionVendedor, { id }));
  fireEvent.click(await screen.findByRole('button',{name:'Volver a consultar'}));
  expect(await screen.findByText('Camisa de lino')).toBeTruthy();
});

it('permite alcanzar las últimas combinaciones y las últimas imágenes de la publicación', async () => {
  const variantes = Array.from({ length: 51 }, (_, i) => ({ sku_id: 'SKU' + (i + 1) }));
  const fotos = Array.from({ length: 15 }, (_, i) => ({ tipo: 'variante', etiqueta: 'Color ' + (i + 1),
    url: '/img/e/8100-' + String(i).padStart(16, '0') + '?v=0' }));
  leer.mockResolvedValueOnce(Response.json({ ...producto, variantes_venta: variantes, fotos }));
  render(createElement(PublicacionVendedor, { id }));
  fireEvent.click(await screen.findByText('Ver 51 variantes de venta'));
  fireEvent.click(screen.getByRole('button', {name:'Siguientes'}));
  fireEvent.click(screen.getByRole('button', {name:'Siguientes'}));
  expect(screen.getByText('SKU51')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name:/Ver más fotos/}));
  expect(screen.getByRole('button', {name:'Color 15 · 15'})).toBeTruthy();
});
