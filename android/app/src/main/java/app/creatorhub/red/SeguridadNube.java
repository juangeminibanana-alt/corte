package app.creatorhub.red;

import app.creatorhub.BuildConfig;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.regex.Pattern;

/** Límites y validación del canal nativo. Sin estado ni secretos persistidos. */
public final class SeguridadNube {
    public static final String ORIGEN = BuildConfig.ORIGEN_SERVICIO;
    public static final String HOST = URI.create(ORIGEN).getHost();
    private static final Pattern VIDEOS_CREADORES_PRODUCTO = Pattern.compile(
            "/api/productos/[0-9]{1,25}/videos-creadores(?:/[0-9]{1,25}/portada)?(?:\\?.*)?");

    /** Las claves que no incluían dominio pertenecen al servicio HTTP histórico. */
    public static String claveDelOrigen(String nombre) {
        return ORIGEN.equals(BuildConfig.ORIGEN_HISTORICO) ? nombre : nombre + "." + HOST;
    }
    public static final int LOTE_BYTES = 224 * 1024;
    private SeguridadNube() { }

    static String nuevoVerificador() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String reto(String verificador) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(verificador.getBytes(StandardCharsets.US_ASCII));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(hash);
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    static String urlVerificacion(String codigo) { return ORIGEN + "/conectar-dispositivo?codigo=" + codigo; }

    public static boolean verificacionPermitida(String url, String codigo) {
        return codigo != null && codigo.matches("[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}") && urlVerificacion(codigo).equals(url);
    }

    public static boolean tokenValido(String token) {
        return token != null && token.matches("corte_native_v1_[A-Za-z0-9_-]{43}");
    }

    public static boolean esRutaVideosCreadores(String ruta) {
        return ruta != null && VIDEOS_CREADORES_PRODUCTO.matcher(ruta).matches();
    }

    public static boolean cabeEnLote(int bytes, int cantidad, String json) {
        return cantidad < 200 && (long) bytes + json.getBytes(StandardCharsets.UTF_8).length
                + (cantidad == 0 ? 0 : 1) <= LOTE_BYTES;
    }

    public static String rutaRemota(String ruta) {
        String r = ruta.startsWith("/lan/v1/") ? ruta.substring(7) : ruta;
        try {
            URI u = new URI(r);
            String p = u.getPath();
            if (r.length() > 4096 || u.isAbsolute() || u.getRawAuthority() != null || u.getFragment() != null
                    || u.getRawPath().contains("%")
                    || p == null || (!p.startsWith("/api/") && !p.startsWith("/img/"))
                    || p.contains("\\") || p.contains("//") || p.indexOf('\0') >= 0
                    || java.util.Arrays.asList(p.split("/")).contains("..") || java.util.Arrays.asList(p.split("/")).contains(".")
                    || p.chars().anyMatch(ch -> ch < 32 || ch == 127)
                    || !u.normalize().getPath().equals(p)) throw new IllegalArgumentException("Ruta no permitida");
            return r;
        } catch (java.net.URISyntaxException e) { throw new IllegalArgumentException("Ruta no permitida", e); }
    }
}
