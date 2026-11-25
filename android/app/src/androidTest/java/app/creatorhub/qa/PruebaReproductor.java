package app.creatorhub.qa;

import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.TextView;
import app.creatorhub.ReproductorTikTokActivity;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** Opt-in con el ejemplo público de la documentación de TikTok. No utiliza una cuenta ni copia archivos de video. */
final class PruebaReproductor {
    private static final String ID = "6718335390845095173";
    private static final String SONDA = "(function(){const v=document.querySelector('video');return {"
            + "oficial:location.origin==='https://www.tiktok.com'&&location.pathname==='/player/v1/" + ID + "',"
            + "puente:typeof window.CreatorHubAndroid!=='undefined',segundo:v?v.currentTime:0,"
            + "cuadros:v?v.getVideoPlaybackQuality().totalVideoFrames:0,ancho:v?v.videoWidth:0,pausa:!v||v.paused}})()";

    static void recorrer(Instrumentation prueba, Bundle resultado) throws Exception {
        Intent intento = new Intent(prueba.getTargetContext(), ReproductorTikTokActivity.class)
                .putExtra("video", ID).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ReproductorTikTokActivity actividad = (ReproductorTikTokActivity) prueba.startActivitySync(intento);
        try {
            long hasta = SystemClock.elapsedRealtime() + 30000;
            double primerSegundo = -1;
            int primerosCuadros = -1;
            while (SystemClock.elapsedRealtime() < hasta) {
                LinkedBlockingQueue<String> lectura = new LinkedBlockingQueue<>();
                prueba.runOnMainSync(() -> {
                    View raiz = actividad.findViewById(android.R.id.content);
                    resultado.putBoolean("abrir_en_tiktok_visible", contieneTexto(raiz, "Abrir en TikTok"));
                    WebView vista = buscarVista(raiz);
                    if (vista == null) lectura.offer("{}");
                    else vista.evaluateJavascript(SONDA, lectura::offer);
                });
                String dato = lectura.poll(3, TimeUnit.SECONDS);
                if ("{}".equals(dato)) throw new AssertionError("La Activity perdió la WebView del reproductor.");
                if (dato != null && dato.startsWith("{")) {
                    JSONObject m = new JSONObject(dato);
                    if (m.optBoolean("puente")) throw new AssertionError("La página remota dispone del puente de CUTGC.");
                    if (m.optBoolean("oficial") && m.optInt("ancho") > 0) {
                        double segundo = m.getDouble("segundo");
                        int cuadros = m.getInt("cuadros");
                        if (primerSegundo < 0) { primerSegundo = segundo; primerosCuadros = cuadros; }
                        resultado.putDouble("avance_segundos", segundo - primerSegundo);
                        resultado.putInt("avance_fotogramas", cuadros - primerosCuadros);
                        if (!m.getBoolean("pausa") && segundo - primerSegundo >= .25 && cuadros - primerosCuadros > 2) {
                            resultado.putString("resultado", "Documento oficial visible, tiempo y fotogramas en avance");
                            return;
                        }
                    }
                }
                SystemClock.sleep(250);
            }
            throw new AssertionError("El reproductor oficial no confirmó reproducción y avance en 30 segundos.");
        } finally {
            prueba.runOnMainSync(actividad::finish);
        }
    }

    private static boolean contieneTexto(View v, String texto) {
        if (v instanceof TextView && v.isShown() && texto.contentEquals(((TextView) v).getText())) return true;
        if (v instanceof ViewGroup) {
            ViewGroup grupo = (ViewGroup) v;
            for (int i = 0; i < grupo.getChildCount(); i++) if (contieneTexto(grupo.getChildAt(i), texto)) return true;
        }
        return false;
    }

    private static WebView buscarVista(View v) {
        if (v instanceof WebView) return (WebView) v;
        if (v instanceof ViewGroup) {
            ViewGroup grupo = (ViewGroup) v;
            for (int i = 0; i < grupo.getChildCount(); i++) {
                WebView hijo = buscarVista(grupo.getChildAt(i));
                if (hijo != null) return hijo;
            }
        }
        return null;
    }
}
