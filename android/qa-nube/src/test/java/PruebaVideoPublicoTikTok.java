import app.creatorhub.web.VideoPublicoTikTok;

/** Ejecutable con javac y java. Comprueba que el puente recibe IDs y construye la URL oficial. */
public final class PruebaVideoPublicoTikTok {
    public static void main(String[] args) {
        String id = "1234567890123456789";
        if (!("https://www.tiktok.com/player/v1/" + id).equals(VideoPublicoTikTok.url(id))) {
            throw new AssertionError("ID válido");
        }
        String autor = "https://www.tiktok.com/@cutgc/video/" + id;
        if (!autor.equals(VideoPublicoTikTok.publicacion(id, autor))) throw new AssertionError("Publicación");
        for (String enlace : new String[]{null, autor + "0", VideoPublicoTikTok.url(id),
                autor.replace("www.tiktok.com", "www.tiktok.com.example.org")}) {
            if (!("https://www.tiktok.com/share/video/" + id).equals(VideoPublicoTikTok.publicacion(id, enlace))) {
                throw new AssertionError("Respaldo incorrecto");
            }
        }
        for (String entrada : new String[]{null, "", " 123", "123/otro", "123?url=otro", "https://ads.tiktok.com",
                "https://www.tiktok.com/player/v1/123", "12345678901234567890123"}) {
            if (VideoPublicoTikTok.url(entrada) != null) throw new AssertionError("Se aceptó un destino inválido");
        }
    }
}
