package app.creatorhub.qa;

import android.content.Context;
import android.content.ContextWrapper;
import android.content.SharedPreferences;
import android.util.Base64;
import app.creatorhub.datos.AlmacenSeguro;
import app.creatorhub.red.CanalNube;
import app.creatorhub.red.SeguridadNube;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/** Comprueba reinicio, PKCE y Keystore reales con los dos endpoints atendidos íntegramente en el APK QA. */
final class PruebaCodigoNube {
    private static final String SOLICITUD = "q123456789012345678901234567890123456789012";
    private static final String CODIGO = "ABCD-EFGH";
    private static final String URL = SeguridadNube.ORIGEN + "/conectar-dispositivo?codigo=" + CODIGO;
    private static final String TOKEN = "corte_native_v1_" + SOLICITUD;
    private static final String PENDIENTE = SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v2");
    private static final String SESION = SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1");
    private String desafio;
    private int inicios, sondeos;

    void probar(Context contexto) throws Exception {
        String archivo = "codigo_qa_" + UUID.randomUUID();
        SharedPreferences prefs = contexto.getSharedPreferences(archivo, Context.MODE_PRIVATE);
        Context aislado = new ContextWrapper(contexto) {
            @Override public SharedPreferences getSharedPreferences(String nombre, int modo) { return prefs; }
        };
        try {
            CanalNube primero = new CanalNube(new AlmacenSeguro(aislado), () -> {});
            primero.iniciarNavegador();
            JSONObject estado = primero.estado();
            exigir(estado.getBoolean("browser_pending") && estado.getBoolean("connecting")
                    && CODIGO.equals(estado.getString("user_code")) && !estado.getBoolean("authenticated"), "El código queda pendiente");
            exigir(!estado.toString().contains(SOLICITUD) && !estado.toString().contains("code_verifier"), "El DTO sólo expone el código visible");
            String pendiente = prefs.getString(PENDIENTE, null);
            exigir(pendiente != null && !pendiente.contains(CODIGO) && !pendiente.contains(SOLICITUD), "Intento cifrado en Android Keystore");

            CanalNube restaurado = new CanalNube(new AlmacenSeguro(aislado), () -> {});
            exigir(URL.equals(restaurado.urlNavegador()) && restaurado.estado().getBoolean("browser_pending"), "El canal restauró el mismo intento");
            restaurado.sondearNavegador();
            CanalNube reabierto = new CanalNube(new AlmacenSeguro(aislado), () -> {});
            exigir(inicios == 1 && sondeos == 1 && reabierto.autenticado(), "Un solo inicio y sondeo conceden la sesión sintética");
            String credencial = prefs.getString(SESION, null);
            exigir(credencial != null && !credencial.contains(TOKEN) && !prefs.contains(PENDIENTE), "Sesión cifrada y pendiente consumido");
            exigir(!reabierto.estado().toString().contains(TOKEN), "El bearer no llega a JavaScript");
        } finally {
            contexto.deleteSharedPreferences(archivo);
        }
    }

    byte[] respuesta(String ruta, String cuerpo) throws IOException {
        try {
            JSONObject entrada = new JSONObject(cuerpo);
            JSONObject salida = new JSONObject();
            if (ruta.equals("/api/native/auth/start")) {
                inicios++;
                desafio = entrada.getString("code_challenge");
                exigir("android".equals(entrada.getString("platform")) && desafio.matches("[A-Za-z0-9_-]{43}")
                        && !entrada.has("code_verifier"), "Inicio PKCE válido sin verificador");
                salida.put("request_id", SOLICITUD).put("user_code", CODIGO).put("verification_uri", URL)
                        .put("expires_in", 600).put("interval", 3);
            } else {
                sondeos++;
                String verifier = entrada.getString("code_verifier");
                byte[] huella = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
                exigir(SOLICITUD.equals(entrada.getString("request_id")) && desafio.equals(
                        Base64.encodeToString(huella, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING)), "PKCE conservado tras recrear CanalNube");
                salida.put("estado", "autorizado").put("device_id", "dispositivo-qa").put("token", TOKEN)
                        .put("owner", new JSONObject().put("uid", "propietario-qa").put("email", "qa@example.invalid"))
                        .put("expires_at", System.currentTimeMillis() / 1000L + 3600);
            }
            return salida.toString().getBytes(StandardCharsets.UTF_8);
        } catch (JSONException | NoSuchAlgorithmException e) {
            throw new IOException("Contrato de dispositivo incompleto", e);
        }
    }

    private static void exigir(boolean valor, String mensaje) {
        if (!valor) throw new AssertionError(mensaje);
    }
}
