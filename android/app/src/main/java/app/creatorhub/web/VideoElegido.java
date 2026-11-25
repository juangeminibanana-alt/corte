package app.creatorhub.web;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import app.creatorhub.red.ClienteHub;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;

/** One user-selected document. The URI stays inside Android and expires on a new selection. */
public final class VideoElegido {
    public static final long MAX = 500L * 1024 * 1024;
    private static final int PARTE = 10 * 1024 * 1024;
    private static final String RUTA = "/api/publicaciones/shop/archivo";
    private static final Pattern RUTA_PARTE = Pattern.compile(RUTA + "/[A-Za-z0-9_-]{1,128}/partes/[1-9][0-9]?");
    private final Uri uri;
    private final String nombre, extension, id;
    private final long bytes;

    private VideoElegido(Uri uri, String nombre, String extension, long bytes) {
        this.uri = uri;
        this.nombre = nombre;
        this.extension = extension;
        this.bytes = bytes;
        this.id = UUID.randomUUID().toString();
    }

    public static VideoElegido abrir(ContentResolver resolver, Uri uri) throws IOException {
        if (uri == null || !"content".equals(uri.getScheme())) throw invalido();
        String nombre = null;
        long bytes = -1;
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int name = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME), size = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (name >= 0) nombre = cursor.getString(name);
                if (size >= 0 && !cursor.isNull(size)) bytes = cursor.getLong(size);
            }
        }
        if (nombre == null || nombre.length() > 255 || !nombre.contains(".")) throw invalido();
        String ext = nombre.substring(nombre.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        if (!ext.matches("mp4|mov|webm|mkv|wmv|avi|3gp|flv|mpeg|mpg")) throw invalido();
        if (bytes < 0) {
            try (InputStream stream = resolver.openInputStream(uri)) {
                if (stream == null) throw invalido();
                byte[] buffer = new byte[65536];
                bytes = 0;
                for (int n; (n = stream.read(buffer)) != -1 && bytes <= MAX;) bytes += n;
            }
        }
        if (bytes <= 0 || bytes > MAX || bytes >= PARTE && !ext.matches("mp4|mov|webm")) throw invalido();
        return new VideoElegido(uri, nombre, ext, bytes);
    }

    public String identificar(String nombre, long bytes) {
        return this.nombre.equals(nombre) && this.bytes == bytes ? id : "";
    }

    public ClienteHub.Peticion preparar(ContentResolver resolver, String metodo, String ruta, long inicio, long fin,
                                        String nombreOriginal, String seleccion, String scope) throws IOException {
        if (!nombre.equals(nombreOriginal) || !id.equals(seleccion) || scope == null || !scope.matches("[0-9a-f]{64}")
                || inicio < 0 || fin <= inicio || fin > bytes || fin - inicio > PARTE) throw invalido();
        boolean directa = "POST".equals(metodo) && RUTA.equals(ruta) && inicio == 0 && fin == bytes && bytes < PARTE;
        if (!directa && !("PUT".equals(metodo) && ruta != null && RUTA_PARTE.matcher(ruta).matches() && bytes >= PARTE)) throw invalido();
        String boundary = "cutgc-" + UUID.randomUUID();
        ByteArrayOutputStream out = new ByteArrayOutputStream((int) (fin - inicio) + 256);
        if (directa) out.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"archivo\"; filename=\"video." +
                extension + "\"\r\nContent-Type: application/octet-stream\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        try (InputStream stream = resolver.openInputStream(uri)) {
            if (stream == null) throw invalido();
            for (long faltan = inicio; faltan > 0;) {
                long avanzados = stream.skip(faltan);
                if (avanzados == 0) { if (stream.read() < 0) throw invalido(); avanzados = 1; }
                faltan -= avanzados;
            }
            byte[] buffer = new byte[65536];
            for (long faltan = fin - inicio; faltan > 0;) {
                int n = stream.read(buffer, 0, (int) Math.min(buffer.length, faltan));
                if (n <= 0) throw invalido();
                out.write(buffer, 0, n);
                faltan -= n;
            }
            if (fin == bytes && stream.read() != -1) throw invalido();
        }
        if (directa) out.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.US_ASCII));
        return new ClienteHub.Peticion(metodo, ruta).cuerpo(out.toByteArray())
                .tipo(directa ? "multipart/form-data; boundary=" + boundary : "application/octet-stream")
                .cabecera("X-Corte-Cache-Scope", scope).lectura(120000).limite(64 * 1024);
    }

    private static IOException invalido() {
        return new IOException("Selecciona de nuevo un video compatible de hasta 500 MiB.");
    }
}
