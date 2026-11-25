import { describe, expect, it } from 'vitest';
import { formato } from './formato';

describe('valores parciales de métricas', () => {
  it('muestra una raya cuando falta un importe o llega una cifra inválida', () => {
    expect(formato.dinero(undefined)).toBe('—');
    expect(formato.dinero(null)).toBe('—');
    expect(formato.dineroAprox(Number.NaN)).toBe('—');
    expect(formato.porcentaje(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('conserva ceros, negativos e importes válidos de un rango parcial', () => {
    expect(formato.dinero(0)).toBe('$0');
    expect(formato.dinero(-123)).toBe('−$1');
    expect(formato.rangoDinero(Number.NaN, 12500, { aprox: true })).toBe('≈ $125');
  });
});
