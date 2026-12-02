import { afterEach, expect, it, vi } from 'vitest';
import { abrirPanelTikTokAds, abrirPromocionarTikTok, AYUDA_AUTORIZAR_TIENDA, PERMISOS_GMV_MAX, urlPermitida } from '../src/plataforma/sistema';

const panel = 'https://ads.tiktok.com/i18n/dashboard';
const promocionar = 'https://www.tiktok.com/promote/web/main';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('abre los portales en la misma pulsación de la web y conserva CUTGC', async () => {
  const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
  const origen = window.location.href;
  const resultado = abrirPanelTikTokAds();
  expect(abrir).toHaveBeenCalledWith(panel, '_blank', 'noopener,noreferrer');
  await expect(resultado).resolves.toBe(true);
  await abrirPromocionarTikTok();
  expect(abrir).toHaveBeenLastCalledWith(promocionar, '_blank', 'noopener,noreferrer');
  expect(window.location.href).toBe(origen);
});

it('entrega el destino al cliente instalado y propaga el rechazo del sistema', async () => {
  const abrirExterno = vi.fn(() => false);
  vi.stubGlobal('CreatorHubAndroid', { abrirExterno });
  await expect(abrirPanelTikTokAds()).resolves.toBe(false);
  expect(abrirExterno).toHaveBeenCalledWith(panel);
});

it('limita la nueva excepción de Ads Manager a su panel oficial', () => {
  expect(urlPermitida(panel)).toBe(true);
  expect(urlPermitida(promocionar)).toBe(true);
  expect(urlPermitida('https://ads.tiktok.com/')).toBe(false);
  expect(urlPermitida(panel + '?redirect=otro')).toBe(false);
});

it('permite sólo las dos páginas oficiales de ayuda de GMV Max', () => {
  for (const url of [AYUDA_AUTORIZAR_TIENDA, PERMISOS_GMV_MAX]) {
    expect(urlPermitida(url)).toBe(true);
    expect(urlPermitida(url + '&redirect=otro')).toBe(false);
    expect(urlPermitida(url.replace('https:', 'http:'))).toBe(false);
    expect(urlPermitida(url.replace('.tiktok.com', '.tiktok.com.example'))).toBe(false);
  }
});
