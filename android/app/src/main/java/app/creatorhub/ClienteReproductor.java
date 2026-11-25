package app.creatorhub;

import android.content.res.Resources;
import android.net.Uri;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import app.creatorhub.web.ServidorAssets;
import app.creatorhub.web.VideoPublicoTikTok;
import java.io.ByteArrayInputStream;
import java.util.HashMap;
import java.util.Map;

/** Sirve el documento local y deja el iframe y sus recursos HTTPS bajo el control de TikTok. */
abstract class ClienteReproductor extends WebViewClient {
    private final Resources recursos;
    private final String pagina;
    private final int documento;
    private final String id;

    ClienteReproductor(Resources recursos, String pagina, int documento, String id) {
        this.recursos = recursos;
        this.pagina = pagina;
        this.documento = documento;
        this.id = id;
    }

    @Override public boolean shouldOverrideUrlLoading(WebView vista, WebResourceRequest peticion) {
        return peticion.isForMainFrame() || !"https".equals(peticion.getUrl().getScheme());
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView vista, WebResourceRequest peticion) {
        Uri uri = peticion.getUrl();
        if (peticion.isForMainFrame() && "GET".equals(peticion.getMethod())
                && pagina.equals(uri.buildUpon().fragment(null).build().toString())) {
            Map<String, String> cabeceras = new HashMap<>();
            cabeceras.put("Cache-Control", "no-store");
            cabeceras.put("Referrer-Policy", "strict-origin-when-cross-origin");
            cabeceras.put("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; "
                    + "style-src 'unsafe-inline'; frame-src https://www.tiktok.com; base-uri 'none'; form-action 'none'");
            return new WebResourceResponse("text/html", "utf-8", 200, "OK", cabeceras, recursos.openRawResource(documento));
        }
        if (peticion.isForMainFrame() || !"https".equals(uri.getScheme())
                || ServidorAssets.HOST.equals(uri.getHost()) || "cutgc-player.invalid".equals(uri.getHost())) {
            return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, new ByteArrayInputStream(new byte[0]));
        }
        return null;
    }

    @Override public void onReceivedHttpError(WebView vista, WebResourceRequest peticion, WebResourceResponse error) {
        avisarSiDocumento(vista, peticion);
    }

    @Override public void onReceivedError(WebView vista, WebResourceRequest peticion, WebResourceError error) {
        avisarSiDocumento(vista, peticion);
    }

    private void avisarSiDocumento(WebView vista, WebResourceRequest peticion) {
        boolean principal = peticion.isForMainFrame();
        if (principal || VideoPublicoTikTok.esMarco(id, peticion.getUrl().toString())) falloDocumento(vista, principal);
    }

    abstract void falloDocumento(WebView vista, boolean principal);
}
