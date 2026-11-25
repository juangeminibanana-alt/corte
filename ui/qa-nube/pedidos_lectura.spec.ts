import { describe, expect, it } from 'vitest';
import type { LineaVista, OrdenVista } from '@/contrato';
import { comisionDelPeriodo, comisionVisiblePedido, nombreLinea, textoTarjetaPedido } from '../src/pantallas/ventas/logica';

function orden(lineas: Array<Pick<LineaVista, 'producto' | 'product_id' | 'imagen'>>): OrdenVista {
  return {
    order_id: '5764123456', fecha: '2026-11-17', creada_at: 1794950400, estado: 'To-SETTLE',
    estado_etiqueta: 'Por liquidar', total_centavos: 95000, comision_estimada_centavos: 21540,
    comision_real_centavos: 0, lineas: lineas.map((linea, i) => ({
      sku_id: String(i), tienda_nombre: 'Tienda de prueba', precio_centavos: null, cantidad: 1, reembolsadas: 0,
      devueltas: 0, comision_bp: null, comision_std_bp: null, comision_ads_bp: null, comision_bono_bp: null,
      com_estimada_centavos: 21540, com_real_centavos: 0, base_estimada_centavos: null, base_real_centavos: null,
      isr_centavos: null, iva_centavos: null, compartido_agencia_centavos: null, tipo_contenido: null,
      content_id: null, actualizada_at: null, es_carrusel: null, ...linea,
    })),
  };
}

describe('ficha de pedido', () => {
  it('quita enlaces del nombre y conserva las palabras del producto', () => {
    expect(nombreLinea({ producto: 'Camisa de lino https://example.com/p?id=5' })).toBe('Camisa de lino');
    expect(nombreLinea({ producto: 'example.com/p?id=5' })).not.toContain('example.com');
    expect(nombreLinea({ producto: '/img/p/123' })).not.toContain('/img/');
  });

  it('cruza nombre y foto de catálogo por ID de producto y no confunde variantes', () => {
    const p = orden([
      { product_id: '123', producto: 'https://example.com/123', imagen: null },
      { product_id: '123', producto: null, imagen: null },
    ]);
    const fila = textoTarjetaPedido(p, new Map([
      ['124', { titulo: 'Otro producto', titulo_corto: null, imagen: '/img/p/124' }],
      ['123', { titulo: 'Camisa de lino de corte clásico', titulo_corto: 'Camisa de lino', imagen: '/img/p/123' }],
    ]));
    expect(fila).toMatchObject({ producto: 'Camisa de lino', imagen: '/img/p/123', extra: 0 });
    expect(textoTarjetaPedido(p, new Map([['124', { titulo: 'Otro producto', titulo_corto: null, imagen: '/img/p/124' }]])).imagen).toBeNull();
  });

  it('mantiene estimación y liquidación separadas incluso cuando la comisión liquidada es cero', () => {
    const p = orden([]);
    expect(comisionVisiblePedido(p)).toEqual({ texto: '$215.40', etiqueta: 'Comisión estimada' });
    expect(comisionVisiblePedido({ ...p, estado: 'SETTLED' })).toEqual({ texto: '$0.00', etiqueta: 'Comisión liquidada' });
    expect(comisionVisiblePedido({ ...p, estado: 'REFUNDED' }).texto).toBe('—');
  });
});

describe('comisión del período', () => {
  it('usa el total informado con dos decimales y conserva cero aunque exista una estimación', () => {
    const kpis = { comision_total_centavos: 123100, comision_estimada_centavos: 128450 };
    expect(comisionDelPeriodo(kpis)).toMatchObject({ etiqueta: 'Comisión del período', valor: '$1,231.00' });
    expect(comisionDelPeriodo({ ...kpis, comision_total_centavos: 0 })).toMatchObject({ etiqueta: 'Comisión del período', valor: '$0.00' });
  });

  it('identifica la estimación de respaldo y distingue una respuesta sin importe', () => {
    expect(comisionDelPeriodo({ comision_estimada_centavos: 128450 })).toMatchObject({ etiqueta: 'Comisión estimada', valor: '$1,284.50' });
    expect(comisionDelPeriodo()).toMatchObject({ etiqueta: 'Comisión del período', valor: '—' });
  });
});
