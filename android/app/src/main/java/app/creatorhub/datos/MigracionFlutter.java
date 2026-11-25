package app.creatorhub.datos;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Adopt a scope-bound Flutter journal without changing the original offline data. */
public final class MigracionFlutter {
    private MigracionFlutter() {}

    public static void importar(File files, File destino, String scope, CopiaSinConexion copia, ColaOps cola) throws IOException {
        File origen = new File(files, "corte_flutter_data");
        File lista = new File(destino, "flutter-importado");
        if (!origen.isDirectory() || lista.isFile()) return;
        try {
            JSONObject snapshot = leer(origen, scope, "snapshot"), outbox = leer(origen, scope, "outbox");
            if (snapshot != null) copia.importarFlutter(snapshot);
            if (outbox != null) {
                JSONArray ops = outbox.getJSONArray("ops");
                for (int i = 0; i < ops.length(); i++) {
                    JSONObject item = ops.getJSONObject(i);
                    if ("pendiente".equals(item.optString("estado"))
                            && cola.agregar(new JSONArray().put(item.getJSONObject("op")).toString()) != 1)
                        throw new IOException("No pudimos recuperar todos los cambios pendientes.");
                }
            }
            if (snapshot != null || outbox != null) {
                if (!destino.isDirectory() && !destino.mkdirs()) throw new IOException("No se pudo iniciar el espacio.");
                CopiaSinConexion.escribirAtomico(lista, new byte[]{1});
            }
        } catch (JSONException e) { throw new IOException("La copia de la versión anterior sigue guardada.", e); }
    }

    private static JSONObject leer(File raiz, String scope, String tipo) throws IOException, JSONException {
        if (!scope.matches("[a-f0-9]{64}")) throw new IOException("Cuenta inválida.");
        File archivo = new File(raiz, "corte.data." + scope + "." + tipo + ".json");
        if (!archivo.isFile()) return null;
        if (archivo.length() > 32L * 1024 * 1024) throw new IOException("Copia demasiado grande.");
        JSONObject doc = new JSONObject(new String(Files.readAllBytes(archivo.toPath()), StandardCharsets.UTF_8));
        if (doc.optInt("version") != 1 || !scope.equals(doc.optString("cache_scope"))) throw new IOException("Copia de otra cuenta.");
        return doc;
    }
}
