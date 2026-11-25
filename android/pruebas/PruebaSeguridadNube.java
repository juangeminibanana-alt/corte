import app.creatorhub.red.SeguridadNube;
import app.creatorhub.red.PoliticaCacheImagenes;
import app.creatorhub.red.ControlPrecargaImagenes;
import java.nio.charset.StandardCharsets;

/** Datos sintéticos; no abre dispositivos, archivos de usuario ni conexiones. */
public final class PruebaSeguridadNube {
    static void comprobar(boolean ok, String mensaje) { if (!ok) throw new AssertionError(mensaje); }
    static void rechazar(String ruta) {
        try { SeguridadNube.rutaRemota(ruta); throw new AssertionError("Se aceptó una ruta ajena"); }
        catch (IllegalArgumentException esperado) { }
    }
    public static void main(String[] args) {
        comprobar(SeguridadNube.rutaRemota("/lan/v1/api/snapshot").equals("/api/snapshot"), "Ruta del snapshot original");
        comprobar(SeguridadNube.rutaRemota("/lan/v1/img/p/123?v=4&t=sm").equals("/img/p/123?v=4&t=sm"), "Imagen original");
        comprobar(SeguridadNube.rutaRemota("/api/muestras?q=caf%C3%A9%20azul&next=%2Fapi%2Fnative%2Fsession")
                .equals("/api/muestras?q=caf%C3%A9%20azul&next=%2Fapi%2Fnative%2Fsession"), "Query codificado legitimo");
        for (String r : new String[] { "https://otro.example/api/a", "//otro.example/api/a", "/api/../fuera", "/api/../api/native/session",
                "/api/./native/session", "/api//native/session", "/api/\\native/session", "/api/\nnative/session", "/api/\tnative/session",
                "/api/%2e%2e/fuera", "/api/%2fotra", "/api/%0d%0aX", "/api/native/%73ession", "/api/native/%2573ession", "/api/a#fragment", "/oauth/shop" }) rechazar(r);
        comprobar(SeguridadNube.tokenValido("corte_native_v1_" + "a".repeat(43)), "Formato bearer propio");
        comprobar(!SeguridadNube.tokenValido("eyJ-token-google"), "No usar token Google como bearer nativo");
        String op = "{\"texto\":\"" + "á".repeat(30000) + "\"}";
        int bytes = "{\"ops\":[]}".getBytes(StandardCharsets.UTF_8).length, cantidad = 0;
        while (SeguridadNube.cabeEnLote(bytes, cantidad, op)) { bytes += op.getBytes(StandardCharsets.UTF_8).length + (cantidad == 0 ? 0 : 1); cantidad++; }
        comprobar(cantidad == 3 && bytes <= 224 * 1024, "Lote Unicode por bytes, bajo límite cloud");
        comprobar(!SeguridadNube.cabeEnLote(10, 200, "{}"), "Tope 200 operaciones");
        String imagen = "/img/v/123456789?v=aaaaaaaa&t=md";
        comprobar(PoliticaCacheImagenes.almacenable(imagen, "\"aaaaaaaa-md\"", "image/webp"), "Versión y variante verificadas");
        for (String etag : new String[]{"\"bbbbbbbb-md\"", "\"aaaaaaaa-sm\"", "W/\"aaaaaaaa-md\"", "\"aaaaaaaa\""})
            comprobar(!PoliticaCacheImagenes.almacenable(imagen, etag, "image/webp"), "No persistir versión/variante/ETag débil distintos");
        comprobar(!PoliticaCacheImagenes.almacenable(imagen, "\"aaaaaaaa-md\"", "text/html"), "No persistir HTML como imagen");
        comprobar(!PoliticaCacheImagenes.almacenable("/img/v/123456789?v=0&t=md", "\"aaaaaaaa-md\"", "image/webp"), "v0 no se persiste");
        ControlPrecargaImagenes control = new ControlPrecargaImagenes();
        comprobar(control.intentar("imagenes-a", 0), "Primer intento tras snapshot");
        comprobar(!control.intentar("imagenes-a", 59999), "304 no provoca reintento inmediato");
        comprobar(control.intentar("imagenes-a", 60000) && control.intentar("imagenes-a", 120000), "Dos reintentos acotados");
        comprobar(!control.intentar("imagenes-a", 999999), "Tope tres por copia/sesión");
        comprobar(control.intentar("imagenes-b", 999999), "Nuevas imágenes tienen presupuesto propio");
        control.reiniciar(); comprobar(control.intentar("imagenes-b", 1000000), "Volver al frente permite recuperar faltantes");
        System.out.println("PASS: origen/rutas, lotes UTF-8, cache ETag/variante/MIME y presupuesto de precarga.");
    }
}
