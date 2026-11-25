package app.creatorhub;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.view.MotionEvent;
import android.view.View;
import android.webkit.ConsoleMessage;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import app.creatorhub.web.ServidorAssets;
import app.creatorhub.web.VideoPublicoTikTok;
import org.json.JSONException;
import org.json.JSONObject;

/** Superficie de video sin puente Java. La interfaz CUTGC recibe los gestos incluso encima del video. */
final class VideoFeed {
    private static final String PAGINA = "https://cutgc-player.invalid/feed.html";
    private final Activity actividad;
    private final WebView principal;
    private final FrameLayout raiz;
    private WebView aislada;
    private String id;
    private boolean play, sonido;
    private double inicio;

    VideoFeed(Activity actividad, WebView principal, FrameLayout raiz) {
        this.actividad = actividad; this.principal = principal; this.raiz = raiz;
    }

    void actualizar(String mensaje) {
        try {
            JSONObject m = new JSONObject(mensaje);
            String nuevo = m.getString("id"), accion = m.getString("accion");
            if (VideoPublicoTikTok.url(nuevo) == null) return;
            if ("cerrar".equals(accion)) { if (nuevo.equals(id)) cerrar(); return; }
            if ("ocultar".equals(accion)) {
                if (nuevo.equals(id) && aislada != null) {
                    play = false; comunicar(); aislada.setVisibility(View.INVISIBLE);
                }
                return;
            }
            String pagina = principal.getUrl();
            if (!"mostrar".equals(accion) || pagina == null || !pagina.startsWith(ServidorAssets.ORIGEN + "/")) { cerrar(); return; }
            String ruta = Uri.parse(pagina).getFragment();
            if (ruta != null && !ruta.isEmpty() && !"/".equals(ruta) && !"/inicio".equals(ruta) && !ruta.startsWith("/inicio?")) { cerrar(); return; }
            double visor = m.getDouble("visor");
            if (visor < 100 || visor > 5000 || principal.getWidth() <= 0) { cerrar(); return; }
            double escala = principal.getWidth() / visor;
            int x = (int) Math.round(m.getDouble("x") * escala), y = (int) Math.round(m.getDouble("y") * escala);
            int ancho = (int) Math.round(m.getDouble("ancho") * escala), alto = (int) Math.round(m.getDouble("alto") * escala);
            // El título y los controles del mismo clip siempre quedan fuera de esta superficie.
            if (x < 0 || y < 0 || (long)x + ancho > principal.getWidth() + 1 || (long)y + alto > principal.getHeight()
                    || alto < 1 || ancho < 1) { cerrar(); return; }
            if (!nuevo.equals(id)) { cerrar(); id = nuevo; inicio = Math.max(0, Math.min(m.optDouble("segundo", 0), 86400)); crear(); }
            FrameLayout.LayoutParams caja = new FrameLayout.LayoutParams(ancho, alto);
            caja.leftMargin = x; caja.topMargin = y; aislada.setLayoutParams(caja);
            aislada.setVisibility(View.VISIBLE);
            play = m.optBoolean("play"); sonido = m.optBoolean("sonido"); comunicar();
        } catch (JSONException | IllegalArgumentException ignorada) { cerrar(); }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void crear() {
        // Devolver false desde ACTION_DOWN hace que FrameLayout asigne el gesto completo a la vista principal.
        // Incluso si el reproductor desaparece a mitad del deslizamiento, el mismo dedo sigue en React.
        final WebView vista = new WebView(actividad) {
            @Override public boolean dispatchTouchEvent(MotionEvent evento) { return false; }
        };
        aislada = vista;
        // Se conserva la portada de React hasta recibir reproducción; el marco permanece activo mientras carga.
        vista.setAlpha(0f);
        vista.setBackgroundColor(Color.BLACK);
        vista.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        vista.setFocusable(false);
        WebSettings w = vista.getSettings();
        w.setJavaScriptEnabled(true); w.setDomStorageEnabled(true); w.setMediaPlaybackRequiresUserGesture(false);
        w.setAllowFileAccess(false); w.setAllowContentAccess(false); w.setSupportMultipleWindows(false);
        w.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        vista.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                if (aislada != vista || !(PAGINA.equals(m.sourceId()) || (PAGINA + "#" + id).equals(m.sourceId()))) return true;
                String s = m.message();
                if (s.matches("cutgc:tiempo=[0-9]{1,5}(\\.[0-9]{1,3})?")) {
                    principal.evaluateJavascript("dispatchEvent(new CustomEvent('creatorhub-feed-player',{detail:{id:'" + id + "',estado:'tiempo',segundo:" + s.substring(13) + "}}))", null);
                    return true;
                }
                if (!s.matches("cutgc:(listo|reproduciendo|pausado|fallo)")) return true;
                if ("cutgc:listo".equals(s)) {
                    if (inicio > 0) vista.evaluateJavascript("window.buscarFeed?.(" + inicio + ")", null);
                    inicio = 0; comunicar();
                }
                if ("cutgc:reproduciendo".equals(s)) vista.setAlpha(1f);
                if ("cutgc:fallo".equals(s)) vista.setAlpha(0f);
                emitirEstado(s.substring(6));
                return true;
            }
        });
        vista.setWebViewClient(new ClienteReproductor(actividad.getResources(), PAGINA, R.raw.video_feed, id) {
            @Override public void onPageFinished(WebView v, String url) {
                if (v == aislada && (PAGINA.equals(url) || (PAGINA + "#" + id).equals(url))) comunicar();
            }

            @Override void falloDocumento(WebView v, boolean documentoPrincipal) {
                if (v == aislada) { v.setAlpha(0f); emitirEstado("fallo"); }
            }

            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detalle) {
                if (v == aislada) {
                    String perdido = id;
                    cerrar();
                    // El mensaje se entrega después de que las demás vistas del proceso hayan recibido la pérdida.
                    principal.post(() -> {
                        if (principal.isAttachedToWindow() && aislada == null)
                            principal.evaluateJavascript("dispatchEvent(new CustomEvent('creatorhub-feed-player',{detail:{id:'"
                                    + perdido + "',estado:'fallo'}}))", null);
                    });
                }
                return true;
            }
        });
        raiz.addView(vista, 1, 1);
        vista.loadUrl(PAGINA + "#" + id);
    }

    private void emitirEstado(String estado) {
        principal.evaluateJavascript("dispatchEvent(new CustomEvent('creatorhub-feed-player',{detail:{id:'" + id
                + "',estado:'" + estado + "'}}))", null);
    }

    private void comunicar() {
        if (aislada != null) aislada.evaluateJavascript("window.controlFeed?.(" + play + "," + sonido + ")", null);
    }

    void cerrar() {
        WebView anterior = aislada; aislada = null; id = null;
        if (anterior != null) { raiz.removeView(anterior); anterior.destroy(); }
    }
}
