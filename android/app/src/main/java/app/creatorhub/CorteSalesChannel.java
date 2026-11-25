package app.creatorhub;

import android.content.Context;
import app.creatorhub.red.ClienteHub;
import app.creatorhub.sales.SalesMessagePolicy;
import app.creatorhub.sales.SalesNotifications;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/** Sales registration remains tied to the device grant and the active creator. */
public final class CorteSalesChannel {
    private static volatile Nucleo active;
    private static final Object lock = new Object();
    private static String lastRegistration;

    private CorteSalesChannel() {}

    static void resume(Nucleo n) {
        active = n;
        if (SalesNotifications.enabled(n.ctx)) n.io.execute(() -> refresh(n));
    }

    public static void tokenChanged() {
        Nucleo n = active;
        if (n != null && SalesNotifications.enabled(n.ctx)) n.io.execute(() -> refresh(n));
    }

    private static void refresh(Nucleo n) {
        synchronized (lock) {
            if (!SalesNotifications.enabled(n.ctx)) return;
            try {
                if (!n.cliente.emparejado()) { disableLocal(n.ctx); return; }
                String scope = currentScope(n);
                if (!scope.equals(SalesNotifications.scope(n.ctx))) { disableLocal(n.ctx); return; }
                if ("concedido".equals(SalesNotifications.permission(n.ctx))) register(n, scope);
            } catch (Exception ignored) { /* retry on resume after an interrupted connection */ }
        }
    }

    private static boolean supported(Context ctx) {
        return !ctx.getPackageName().endsWith(".dev") && !FirebaseApp.getApps(ctx).isEmpty();
    }

    public static JSONObject state(Nucleo n) throws JSONException {
        boolean available = supported(n.ctx);
        return new JSONObject().put("supported", available).put("enabled", available && SalesNotifications.enabled(n.ctx))
                .put("permission", available ? SalesNotifications.permission(n.ctx) : "no_disponible");
    }

    public static JSONObject configure(Nucleo n, boolean enabled) throws Exception {
        synchronized (lock) {
            if (!supported(n.ctx)) return state(n);
            if (enabled) {
                if (!"concedido".equals(SalesNotifications.permission(n.ctx))) return state(n);
                String scope = currentScope(n);
                try {
                    SalesNotifications.configure(n.ctx, true, scope);
                    register(n, scope);
                } catch (Exception e) { disableLocal(n.ctx); throw e; }
            } else {
                String scope = SalesNotifications.scope(n.ctx);
                disableLocal(n.ctx);
                if (n.cliente.emparejado()) {
                    if (scope == null) scope = currentScope(n);
                    ClienteHub.Respuesta r = n.cliente.pedir(new ClienteHub.Peticion("DELETE", "/api/push/register")
                            .cabecera("X-Corte-Cache-Scope", scope));
                    if (r.codigo / 100 != 2) throw new IOException();
                }
            }
            return state(n);
        }
    }

    public static void disableLocal(Context ctx) {
        synchronized (lock) {
            SalesNotifications.configure(ctx, false, null);
            lastRegistration = null;
        }
    }

    private static String currentScope(Nucleo n) throws IOException {
        ClienteHub.Respuesta r = n.cliente.pedir(new ClienteHub.Peticion("GET", "/api/native/session").lectura(15000));
        JSONObject j = r.json();
        String scope = j == null ? "" : j.optString("cache_scope");
        if (r.codigo != 200 || !SalesMessagePolicy.validScope(scope)) throw new IOException("Vuelve a conectar tu cuenta.");
        return scope;
    }

    private static void register(Nucleo n, String scope) throws Exception {
        String token = Tasks.await(FirebaseMessaging.getInstance().getToken(), 20, TimeUnit.SECONDS);
        if (token == null || token.isEmpty()) throw new IOException();
        String registration = scope + ":" + token;
        if (registration.equals(lastRegistration)) return;
        byte[] body = new JSONObject().put("platform", "android").put("permission", "concedido")
                .put("token", token).toString().getBytes(StandardCharsets.UTF_8);
        ClienteHub.Respuesta r = n.cliente.pedir(new ClienteHub.Peticion("POST", "/api/push/register")
                .cuerpo(body).cabecera("X-Corte-Cache-Scope", scope));
        if (r.codigo / 100 != 2) throw new IOException();
        SalesNotifications.rememberToken(n.ctx, token);
        lastRegistration = registration;
    }
}
