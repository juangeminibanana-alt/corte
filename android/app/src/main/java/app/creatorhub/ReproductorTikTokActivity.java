package app.creatorhub;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
import app.creatorhub.web.ServidorAssets;
import java.io.ByteArrayInputStream;
import app.creatorhub.web.VideoPublicoTikTok;

/** Reproduce un único video en una WebView sin el puente Java de la interfaz de CUTGC. */
public final class ReproductorTikTokActivity extends Activity {
    private static final String VIDEO = "video";
    private static final String ENLACE = "enlace";
    private WebView web;
    private LinearLayout raiz;
    private TextView estado;
    private Button reintento;
    private String id;
    private String publicacion;

    public static boolean abrir(Activity origen, String id, String enlace) {
        if (VideoPublicoTikTok.url(id) == null || origen.isFinishing() || origen.isDestroyed()) return false;
        origen.runOnUiThread(() -> {
            if (!origen.isFinishing() && !origen.isDestroyed()) {
                origen.startActivity(new Intent(origen, ReproductorTikTokActivity.class).putExtra(VIDEO, id)
                        .putExtra(ENLACE, VideoPublicoTikTok.publicacion(id, enlace)));
            }
        });
        return true;
    }

    @Override protected void onCreate(Bundle guardado) {
        super.onCreate(guardado);
        id = getIntent().getStringExtra(VIDEO);
        publicacion = VideoPublicoTikTok.publicacion(id, getIntent().getStringExtra(ENLACE));
        if (publicacion == null) {
            finish();
            return;
        }

        raiz = new LinearLayout(this);
        raiz.setOrientation(LinearLayout.VERTICAL);
        raiz.setFitsSystemWindows(true);
        raiz.setBackgroundColor(getColor(R.color.cutgc_chrome));
        LinearLayout barra = new LinearLayout(this);
        barra.setGravity(Gravity.CENTER_VERTICAL);
        TextView titulo = new TextView(this);
        titulo.setPadding(Math.round(16 * getResources().getDisplayMetrics().density), 0, 0, 0);
        titulo.setText(R.string.reproductor_titulo);
        titulo.setTextSize(16);
        titulo.setTextColor(getColor(R.color.cutgc_on_action));
        barra.addView(titulo, new LinearLayout.LayoutParams(0, -2, 1));
        barra.addView(boton(R.string.reproductor_cerrar, this::finish));
        raiz.addView(barra, -1, -2);

        estado = new TextView(this);
        estado.setTextColor(getColor(R.color.cutgc_on_action));
        estado.setGravity(Gravity.CENTER);
        estado.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        raiz.addView(estado, -1, -2);
        reintento = boton(R.string.recuperacion_reintentar, this::cargar);
        raiz.addView(reintento, -1, -2);
        raiz.addView(boton(R.string.reproductor_abrir_fuera, this::abrirPublicacion), -1, -2);
        setContentView(raiz);
        cargar();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void cargar() {
        estado.setText(R.string.reproductor_cargando);
        estado.setVisibility(View.VISIBLE);
        reintento.setVisibility(View.GONE);
        if (web == null) {
            try {
                web = new WebView(this);
            } catch (RuntimeException sinWebView) {
                mostrarError(R.string.reproductor_error);
                return;
            }
            WebSettings ajustes = web.getSettings();
            ajustes.setJavaScriptEnabled(true);
            ajustes.setDomStorageEnabled(true);
            ajustes.setAllowFileAccess(false);
            ajustes.setAllowContentAccess(false);
            ajustes.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            ajustes.setGeolocationEnabled(false);
            ajustes.setSupportMultipleWindows(false);
            ajustes.setMediaPlaybackRequiresUserGesture(false);
            ajustes.setUseWideViewPort(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
            web.setWebChromeClient(new WebChromeClient());
            web.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                    return !permite(r);
                }

                @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                    if (permite(r)) return null; // Petición original, sin proxy ni credenciales de CUTGC.
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null,
                            new ByteArrayInputStream(new byte[0]));
                }

                private boolean permite(WebResourceRequest r) {
                    Uri uri = r.getUrl();
                    if (r.isForMainFrame()) return VideoPublicoTikTok.esMarco(id, uri.toString());
                    return "https".equals(uri.getScheme()) && !ServidorAssets.HOST.equals(uri.getHost())
                            && !"cutgc-player.invalid".equals(uri.getHost());
                }

                @Override public void onPageFinished(WebView v, String url) {
                    if (v == web && VideoPublicoTikTok.esMarco(id, url) && reintento.getVisibility() != View.VISIBLE)
                        estado.setVisibility(View.GONE);
                }

                @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                    if (v == web && r.isForMainFrame()) mostrarError(R.string.reproductor_error);
                }

                @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
                    if (v == web && r.isForMainFrame()) mostrarError(R.string.reproductor_error);
                }

                @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detalle) {
                    if (v == web) { retirarWeb(); mostrarError(R.string.reproductor_error); }
                    return true;
                }
            });
            // El documento oficial ocupa su propia WebView, sin JavascriptInterface.
            raiz.addView(web, 2, new LinearLayout.LayoutParams(-1, 0, 1));
        }
        web.loadUrl(VideoPublicoTikTok.reproductorSuperior(id));
    }

    private void abrirPublicacion() {
        try {
            CustomTabsIntent pestana = new CustomTabsIntent.Builder().setShowTitle(true).build();
            String navegador = CustomTabsClient.getPackageName(this, null);
            if (navegador != null) pestana.intent.setPackage(navegador);
            pestana.launchUrl(this, Uri.parse(publicacion));
        } catch (ActivityNotFoundException | SecurityException sinNavegador) {
            mostrarError(R.string.reproductor_sin_navegador);
        }
    }

    private void mostrarError(int mensaje) {
        estado.setText(mensaje);
        estado.setVisibility(View.VISIBLE);
        reintento.setVisibility(View.VISIBLE);
    }

    private void retirarWeb() {
        if (web == null) return;
        WebView anterior = web;
        web = null;
        raiz.removeView(anterior);
        anterior.destroy();
    }

    private Button boton(int etiqueta, Runnable accion) {
        Button boton = new Button(this, null, android.R.attr.borderlessButtonStyle);
        boton.setText(etiqueta);
        boton.setAllCaps(false);
        boton.setTextColor(getColor(R.color.cutgc_on_action));
        boton.setOnClickListener(v -> accion.run());
        return boton;
    }

    @Override protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override protected void onDestroy() {
        retirarWeb();
        super.onDestroy();
    }
}
