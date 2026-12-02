package app.creatorhub.web;

import org.junit.Test;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

public final class VideoPublicoTikTokTest {
    @Test public void elDocumentoSuperiorSeConstruyeConUnIdSinIncluirEnlacesDelServidor() {
        assertEquals("https://www.tiktok.com/player/v1/6718335390845095173?autoplay=1",
                VideoPublicoTikTok.reproductorSuperior("6718335390845095173"));
        for (String falso : new String[]{null, "671?src=https://otro.invalid", "12/../login", "9#otra"}) {
            assertNull(VideoPublicoTikTok.reproductorSuperior(falso));
        }
    }

    @Test public void soloElDocumentoDelVideoActivoDeterminaElFalloDelReproductor() {
        String id = "6718335390845095173";
        String marco = VideoPublicoTikTok.url(id);
        assertEquals(marco, VideoPublicoTikTok.publicacion(id, marco));
        assertEquals("https://www.tiktok.com/share/video/" + id, VideoPublicoTikTok.publicacion(id, marco + "0"));
        assertTrue(VideoPublicoTikTok.esMarco(id, marco));
        assertTrue(VideoPublicoTikTok.esMarco(id, marco + "?autoplay=1"));
        for (String otro : new String[]{null, "", marco + "0", marco + "/cover.jpg",
                marco.replace("https://", "http://"), marco.replace("www.tiktok.com", "otro.invalid"),
                "https://www.tiktok.com/login", "https://example.test/?" + marco}) {
            assertFalse(VideoPublicoTikTok.esMarco(id, otro));
        }
        assertFalse(VideoPublicoTikTok.esMarco(null, marco));
    }
}
