package app.creatorhub.web;

import java.net.URI;

/** Construye la única URL que carga el reproductor nativo, a partir del ID que devolvió TikTok. */
public final class VideoPublicoTikTok {
    private VideoPublicoTikTok() {}

    public static String url(String id) {
        return id != null && id.matches("[0-9]{1,22}") ? "https://www.tiktok.com/player/v1/" + id : null;
    }

    public static String reproductorSuperior(String id) {
        String reproductor = url(id);
        return reproductor == null ? null : reproductor + "?autoplay=1";
    }

    /** Sólo el documento de este video. Un 404 de miniatura, analítica u otro video no termina la sesión. */
    public static boolean esMarco(String id, String destino) {
        String marco = url(id);
        return marco != null && destino != null && (destino.equals(marco) || destino.startsWith(marco + "?"));
    }

    public static String publicacion(String id, String enlace) {
        String reproductor = url(id);
        if (reproductor == null) return null;
        if (reproductor.equals(enlace)) return reproductor;
        if (enlace != null && enlace.length() <= 2048) {
            try {
                URI uri = URI.create(enlace);
                String ruta = uri.getRawPath();
                if ("https".equals(uri.getScheme()) && "www.tiktok.com".equals(uri.getRawAuthority())
                        && ruta != null && ruta.matches("/@[a-zA-Z0-9._]+/video/" + id + "/?")) {
                    return "https://www.tiktok.com" + ruta;
                }
            } catch (IllegalArgumentException ignorada) { /* Abrir por ID. */ }
        }
        return "https://www.tiktok.com/share/video/" + id;
    }
}
