"""Compara el documento superior y el iframe del player oficial con el ejemplo de TikTok."""

import argparse
import json
import shutil
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Error, sync_playwright

ID = "6718335390845095173"
DESTINO = f"https://www.tiktok.com/player/v1/{ID}?autoplay=1"
HOST = "https://cutgc-player.invalid/feed.html"
RAW = Path(__file__).resolve().parents[2] / "app/src/main/res/raw/video_feed.html"
SONDA = """v => ({segundo: v.currentTime, cuadros: v.getVideoPlaybackQuality().totalVideoFrames,
                  ancho: v.videoWidth, alto: v.videoHeight, pausa: v.paused})"""


def medir(navegador, dispositivo, incrustado):
    contexto = navegador.new_context(**dispositivo)
    try:
        pagina = contexto.new_page()
        respuestas = []
        pagina.on("response", lambda r: respuestas.append(r.status)
                  if r.request.resource_type == "document" and urlsplit(r.url).path == f"/player/v1/{ID}" else None)
        if incrustado:
            contexto.route(HOST, lambda r: r.fulfill(content_type="text/html", body=RAW.read_text()))
            pagina.goto(f"{HOST}#{ID}", wait_until="domcontentloaded")
            pagina.evaluate("window.controlFeed(true,false)")
        else:
            pagina.goto(DESTINO, wait_until="domcontentloaded")
        muestras = []
        hasta = time.monotonic() + 18
        while time.monotonic() < hasta:
            for marco in pagina.frames:
                if urlsplit(marco.url).hostname != "www.tiktok.com":
                    continue
                try:
                    visibles = marco.locator("video:visible").evaluate_all(f"vs => vs.map({SONDA})")
                except Error:
                    continue
                for muestra in visibles:
                    if muestra["ancho"] <= 0 or (muestras and muestra["segundo"] == muestras[-1]["segundo"]):
                        continue
                    muestras.append(muestra)
                    if (not muestra["pausa"] and muestra["segundo"] > muestras[0]["segundo"] + .25
                            and muestra["cuadros"] > muestras[0]["cuadros"] + 2):
                        return {"http": respuestas, "muestras": [muestras[0], muestra], "avance": True}
            pagina.wait_for_timeout(500)
        return {"http": respuestas, "muestras": muestras[:2], "avance": False}
    finally:
        contexto.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--movil", action="store_true", help="Emular un Pixel 7 en Chromium")
    args = parser.parse_args()
    with sync_playwright() as pw:
        navegador = pw.chromium.launch(executable_path=shutil.which("chromium"))
        try:
            opciones = pw.devices["Pixel 7"] if args.movil else {"viewport": {"width": 1100, "height": 800}}
            resultados = {nombre: medir(navegador, opciones, incrustado)
                          for nombre, incrustado in [("superior", False), ("iframe", True)]}
            print(json.dumps(resultados, ensure_ascii=False, indent=2))
            raise SystemExit(0 if resultados["superior"]["avance"] else 1)
        finally:
            navegador.close()
