"""Prueba los HTML que carga Android con Chromium, Playwright y un WebM sintético de FFmpeg."""

import shutil
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

RAW = Path(__file__).resolve().parents[2] / "app/src/main/res/raw"
ID = "6718335390845095173"
TIKTOK = "https://www.tiktok.com"
FEED = "https://cutgc-player.invalid/feed.html"
PROVEEDOR = """<!doctype html><video muted playsinline loop src="/ensayo.webm"></video><script>
const v = document.querySelector('video');
function avisar(type,value) {
  parent.postMessage({'x-tiktok-player':true,type,value}, new URL(document.referrer).origin);
}
v.onplaying = () => avisar('onStateChange',1);
v.onpause = () => avisar('onStateChange',2);
v.ontimeupdate = () => avisar('onCurrentTime',{currentTime:v.currentTime});
addEventListener('message', e => {
  if(e.source!==parent || e.origin!==new URL(document.referrer).origin) return;
  if(e.data.type==='play') v.play();
  if(e.data.type==='pause') v.pause();
  if(e.data.type==='mute') v.muted=true;
  if(e.data.type==='unMute') v.muted=false;
});
avisar('onPlayerReady');
</script>"""


class Reproductor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with TemporaryDirectory() as tmp:
            medio = Path(tmp) / "ensayo.webm"
            subprocess.run(
                ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=96x128:rate=12",
                 "-t", "3", "-c:v", "libvpx", "-threads", "1", str(medio)], check=True
            )
            cls.webm = medio.read_bytes()
        cls.pw = sync_playwright().start()
        cls.navegador = cls.pw.chromium.launch(executable_path=shutil.which("chromium"))

    @classmethod
    def tearDownClass(cls):
        cls.navegador.close()
        cls.pw.stop()

    def setUp(self):
        self.ctx = self.navegador.new_context(viewport={"width": 390, "height": 844})
        self.addCleanup(self.ctx.close)
        self.page = self.ctx.new_page()

    def abrir(self, pagina, plantilla, proveedor=PROVEEDOR):
        peticiones = []

        def servir(route):
            destino = urlsplit(route.request.url)
            if route.request.url == pagina:
                route.fulfill(content_type="text/html", body=(RAW / plantilla).read_text())
            elif destino.hostname == "www.tiktok.com" and destino.path == "/player/v1/" + ID:
                peticiones.append(route.request.all_headers())
                route.fulfill(content_type="text/html", body=proveedor)
            elif destino.hostname == "www.tiktok.com" and destino.path == "/ensayo.webm":
                route.fulfill(content_type="video/webm", body=self.webm)
            else:
                route.abort()

        self.ctx.route("**/*", servir)
        self.page.goto(pagina + "#" + ID)
        frame = self.page.frame(url=TIKTOK + "/player/v1/" + ID + "*")
        self.assertIsNotNone(frame)
        self.assertEqual(peticiones[0]["referer"], "https://" + urlsplit(pagina).hostname + "/")
        self.assertNotIn("authorization", peticiones[0])
        return frame

    def test_feed_reproduce_y_pausa_con_el_medio_local(self):
        mensajes = []
        self.page.on("console", lambda m: mensajes.append(m.text))
        frame = self.abrir(FEED, "video_feed.html")
        self.assertIn("cutgc:listo", mensajes)
        self.page.evaluate("window.controlFeed(true,false)")
        frame.wait_for_function("v.currentTime > .35 && v.getVideoPlaybackQuality().totalVideoFrames > 0")
        self.assertIn("cutgc:reproduciendo", mensajes)
        with self.page.expect_event("console", predicate=lambda m: m.text == "cutgc:pausado"):
            self.page.evaluate("window.controlFeed(false,false)")
        self.assertTrue(frame.evaluate("v.paused"))

    def test_feed_muestra_el_video_si_solo_avanza_el_tiempo(self):
        proveedor = PROVEEDOR.replace("avisar('onPlayerReady');", "").replace(
            "v.onplaying = () => avisar('onStateChange',1);", ""
        )
        frame = self.abrir(FEED, "video_feed.html", proveedor)
        with self.page.expect_event("console", predicate=lambda m: m.text == "cutgc:reproduciendo"):
            self.page.evaluate("window.controlFeed(true,false)")
        frame.wait_for_function("v.currentTime > .35 && v.getVideoPlaybackQuality().totalVideoFrames > 0")

if __name__ == "__main__":
    unittest.main()
