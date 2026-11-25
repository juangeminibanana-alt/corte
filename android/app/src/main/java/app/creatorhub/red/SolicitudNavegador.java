package app.creatorhub.red;

import org.json.JSONException;
import org.json.JSONObject;

/** Datos privados de una solicitud. La URL pública se reconstruye con el origen fijo y el código validado. */
final class SolicitudNavegador {
    static final int MAX_EDAD = 600;
    final String codigo;
    final long vence;
    final int intervalo;
    private final String id, verificador;

    private SolicitudNavegador(String id, String verificador, String codigo, long vence, int intervalo) {
        this.id = id;
        this.verificador = verificador;
        this.codigo = codigo;
        this.vence = vence;
        this.intervalo = intervalo;
    }

    static SolicitudNavegador desdeServidor(JSONObject json, String verificador, long ahora) throws JSONException {
        if (json == null) throw new JSONException("Respuesta vacía");
        long duracion = json.optLong("expires_in");
        String codigo = json.optString("user_code");
        if (duracion < 1 || duracion > MAX_EDAD || !SeguridadNube.verificacionPermitida(json.optString("verification_uri"), codigo))
            throw new JSONException("Código, destino o duración inválidos");
        return validar(json.optString("request_id"), verificador, codigo, ahora + duracion, json.optInt("interval", 3), ahora);
    }

    static SolicitudNavegador leer(JSONObject json, long ahora) throws JSONException {
        return validar(json.optString("request_id"), json.optString("code_verifier"), json.optString("user_code"),
                json.optLong("expires_at"), json.optInt("interval"), ahora);
    }

    private static SolicitudNavegador validar(String id, String verificador, String codigo, long vence, int intervalo,
                                              long ahora) throws JSONException {
        if (!id.matches("[A-Za-z0-9_-]{43}") || !verificador.matches("[A-Za-z0-9_-]{43}")
                || !SeguridadNube.verificacionPermitida(SeguridadNube.urlVerificacion(codigo), codigo)
                || vence <= ahora || vence > ahora + MAX_EDAD || intervalo < 1 || intervalo > MAX_EDAD)
            throw new JSONException("Solicitud inválida o vencida");
        return new SolicitudNavegador(id, verificador, codigo, vence, intervalo);
    }

    JSONObject peticionSondeo() {
        try { return new JSONObject().put("request_id", id).put("code_verifier", verificador); }
        catch (JSONException e) { throw new IllegalStateException(e); }
    }

    JSONObject serializar() throws JSONException {
        return peticionSondeo().put("user_code", codigo).put("expires_at", vence).put("interval", intervalo);
    }
}
