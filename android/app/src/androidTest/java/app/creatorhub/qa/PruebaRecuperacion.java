package app.creatorhub.qa;

import android.app.Activity;
import android.app.Application;
import android.app.Instrumentation;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Build;
import android.view.View;
import android.view.WindowInsetsController;
import android.os.Bundle;
import android.net.Uri;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.Button;
import app.creatorhub.BuildConfig;
import app.creatorhub.DiagnosticActivity;
import app.creatorhub.Nucleo;
import app.creatorhub.web.ProxyHub;
import app.creatorhub.web.ServidorAssets;
import java.util.Collections;
import java.util.Scanner;
import org.json.JSONObject;
import app.creatorhub.MainActivity;
import app.creatorhub.R;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Prueba el callback de pérdida en la Activity de desarrollo sin terminar ningún proceso WebView. */
public final class PruebaRecuperacion extends Instrumentation {
    private boolean reproductor;

    @Override public void onCreate(Bundle argumentos) {
        super.onCreate(argumentos);
        reproductor = argumentos != null && "publico".equals(argumentos.getString("reproductor"));
        start();
    }

    @Override public void onStart() {
        Bundle resultado = new Bundle();
        if (!getTargetContext().getPackageName().endsWith(".dev")) {
            resultado.putString("fallo", "Este recorrido solo admite el paquete de desarrollo.");
            finish(Activity.RESULT_CANCELED, resultado);
            return;
        }
        if (reproductor) {
            try {
                PruebaReproductor.recorrer(this, resultado);
                finish(Activity.RESULT_OK, resultado);
            } catch (Exception | AssertionError e) {
                resultado.putString("fallo", e.toString());
                finish(Activity.RESULT_CANCELED, resultado);
            }
            return;
        }
        Application app = (Application) getTargetContext().getApplicationContext();
        LinkedBlockingQueue<MainActivity> reanudadas = new LinkedBlockingQueue<>();
        Application.ActivityLifecycleCallbacks observador = new Application.ActivityLifecycleCallbacks() {
            public void onActivityResumed(Activity a) { if (a instanceof MainActivity) reanudadas.offer((MainActivity) a); }
            public void onActivityCreated(Activity a, Bundle s) { }
            public void onActivityStarted(Activity a) { }
            public void onActivityPaused(Activity a) { }
            public void onActivityStopped(Activity a) { }
            public void onActivitySaveInstanceState(Activity a, Bundle s) { }
            public void onActivityDestroyed(Activity a) { }
        };
        int codigo = Activity.RESULT_CANCELED;
        app.registerActivityLifecycleCallbacks(observador);
        try {
            Intent abrir = new Intent(getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            MainActivity inicial = (MainActivity) startActivitySync(abrir);
            resultado.putString("modo_acceso_apk", comprobarSesion(inicial));
            reanudadas.clear();
            enUi(() -> {
                WebView web = inicial.vista();
                if (web != null) {
                    // El callback de producción no usa los detalles de telemetría. Se simula su recepción en la vista viva.
                    exigir(web.getWebViewClient().onRenderProcessGone(web, null), "El cliente rechazó el callback.");
                    exigir(!web.isAttachedToWindow(), "La WebView retirada sigue en la jerarquía.");
                    resultado.putString("origen", "Callback simulado, sin caída del proceso");
                } else {
                    resultado.putString("origen", "La Activity ya mostraba el estado de recuperación");
                }
                comprobarPanel(inicial);
                inicial.recreate();
            });
            MainActivity restaurada = siguiente(reanudadas, inicial);
            enUi(() -> comprobarPanel(restaurada));

            // Interceptar la intención permite comprobar el destino del botón sin lanzar el proceso de diagnóstico.
            ActivityMonitor diagnostico = addMonitor(DiagnosticActivity.class.getName(), null, true);
            try {
                enUi(() -> restaurada.findViewById(R.id.recuperacion_diagnostico).performClick());
                exigir(diagnostico.getHits() == 1, "El botón no abrió el destino de diagnóstico.");
            } finally {
                removeMonitor(diagnostico);
            }
            enUi(() -> {
                Button reintentar = restaurada.findViewById(R.id.recuperacion_reintentar);
                reintentar.performClick();
                exigir(!reintentar.isEnabled(), "Reintentar quedó habilitado tras la primera pulsación.");
                reintentar.performClick();
            });
            MainActivity nueva = siguiente(reanudadas, restaurada);
            enUi(() -> {
                if (nueva.vista() == null) comprobarPanel(nueva);
                resultado.putString("reintento", nueva.vista() == null ? "Siguiente pérdida contenida" : "Nueva WebView");
                nueva.finish();
            });
            resultado.putString("resultado", "Panel, restauración, destino de diagnóstico y reintento comprobados");
            codigo = Activity.RESULT_OK;
        } catch (Exception | AssertionError e) {
            resultado.putString("fallo", e.toString());
        } finally {
            app.unregisterActivityLifecycleCallbacks(observador);
            finish(codigo, resultado);
        }
    }

    @SuppressWarnings("deprecation")
    private static void comprobarPanel(MainActivity actividad) {
        boolean claro = (actividad.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                != Configuration.UI_MODE_NIGHT_YES;
        int mascara, indicadores;
        if (Build.VERSION.SDK_INT >= 30) {
            mascara = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            indicadores = actividad.getWindow().getInsetsController().getSystemBarsAppearance();
        } else {
            mascara = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            indicadores = actividad.getWindow().getDecorView().getSystemUiVisibility();
        }
        exigir((indicadores & mascara) == (claro ? mascara : 0), "Los iconos de las barras no contrastan con el lienzo.");
        if (Build.VERSION.SDK_INT < 35) {
            int fondo = actividad.getColor(R.color.cutgc_canvas);
            exigir(actividad.getWindow().getStatusBarColor() == fondo && actividad.getWindow().getNavigationBarColor() == fondo,
                    "El fondo de las barras no coincide con la vista nativa.");
        }
        exigir(actividad.vista() == null, "El estado de recuperación aún conserva la WebView.");
        exigir(actividad.findViewById(R.id.recuperacion_titulo).isShown(), "El título nativo está oculto.");
        for (int id : new int[]{R.id.recuperacion_reintentar, R.id.recuperacion_diagnostico}) {
            Button boton = actividad.findViewById(id);
            exigir(boton.isShown() && boton.isFocusable() && boton.isEnabled() && boton.length() > 0, "Acción inaccesible.");
            int minimo = Math.round(48 * actividad.getResources().getDisplayMetrics().density);
            exigir(boton.getMinHeight() >= minimo, "La acción mide menos de 48 dp.");
        }
    }

    /** Lee el mismo endpoint local que consulta React usando el estado configurado en onCreate. */
    private static String comprobarSesion(MainActivity actividad) throws Exception {
        ServidorAssets servidor = new ServidorAssets(actividad.getAssets(), new ProxyHub(Nucleo.de(actividad)));
        WebResourceResponse respuesta = servidor.interceptar("GET", Uri.parse(ServidorAssets.ORIGEN + "/api/native/session"), Collections.emptyMap());
        exigir(respuesta != null && respuesta.getStatusCode() == 200, "El GET local de sesión no devolvió 200.");
        JSONObject estado;
        try (Scanner datos = new Scanner(respuesta.getData(), "UTF-8")) {
            estado = new JSONObject(datos.useDelimiter("\\A").next());
        }
        if (!BuildConfig.CLOUD_ENABLED) {
            exigir(!estado.getBoolean("native_client") && estado.getBoolean("local_only"), "La edición local no se identificó.");
            return "hub local";
        }
        exigir(estado.getBoolean("native_client") && "android".equals(estado.getString("platform")), "La ruta no identificó el cliente Android.");
        boolean navegador = actividad.getString(R.string.default_web_client_id).trim().isEmpty();
        exigir(estado.getBoolean("browser_login") == navegador, "El modo de acceso no corresponde a los recursos del APK.");
        for (String campo : new String[]{"token", "code_verifier", "request_id", "verification_uri"}) {
            exigir(!estado.has(campo), "La respuesta local contiene una credencial o un dato privado de la autorización.");
        }
        return navegador ? "navegador" : "selector";
    }

    private static MainActivity siguiente(LinkedBlockingQueue<MainActivity> cola, MainActivity anterior) throws InterruptedException {
        long limite = System.nanoTime() + TimeUnit.SECONDS.toNanos(120);
        MainActivity actividad;
        do {
            actividad = cola.poll(Math.max(0, limite - System.nanoTime()), TimeUnit.NANOSECONDS);
        } while (actividad == anterior);
        exigir(actividad != null, "Android no reanudó la siguiente Activity.");
        return actividad;
    }

    private void enUi(Runnable paso) {
        AtomicReference<Throwable> fallo = new AtomicReference<>();
        runOnMainSync(() -> {
            try { paso.run(); } catch (RuntimeException | AssertionError e) { fallo.set(e); }
        });
        if (fallo.get() != null) throw new AssertionError(fallo.get());
    }

    private static void exigir(boolean correcto, String mensaje) {
        if (!correcto) throw new AssertionError(mensaje);
    }
}
