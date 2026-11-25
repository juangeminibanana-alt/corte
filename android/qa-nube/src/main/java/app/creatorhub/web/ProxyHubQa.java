package app.creatorhub.web;

import android.net.Uri;
import android.webkit.WebResourceResponse;
import java.util.Collections;

/** Entrada para la instrumentación de qa-nube. Comprueba el contrato del proxy al compilar el APK de pruebas. */
public final class ProxyHubQa {
    private ProxyHubQa() { }

    public static WebResourceResponse leer(ProxyHub proxy, String ruta) {
        Uri uri = Uri.parse("https://appassets.androidplatform.net" + ruta);
        return proxy.atender("GET", uri, Collections.emptyMap());
    }
}
