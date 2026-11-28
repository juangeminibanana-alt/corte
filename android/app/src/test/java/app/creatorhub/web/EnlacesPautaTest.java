package app.creatorhub.web;

import org.junit.Test;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class EnlacesPautaTest {
    @Test public void admitePromocionarElVideoYElPanelExactoDeAds() {
        assertTrue(PuenteJs.urlPermitida("https://www.tiktok.com/promote/web/main"));
        assertTrue(PuenteJs.urlPermitida("https://www.tiktok.com/@creador/video/123"));
        String panel = "https://ads.tiktok.com/i18n/dashboard";
        assertTrue(PuenteJs.urlPermitida(panel));
        for (String url : new String[]{panel + "?next=otro", panel + "#pago", panel + "/",
                panel.replace("dashboard", "login"), panel.replace("https:", "http:"),
                panel.replace(".com/", ".com:444/"), panel.replace("ads.", "usuario@ads."),
                panel.replace(".com/", ".com.otro.test/")}) {
            assertFalse(url, PuenteJs.urlPermitida(url));
        }
    }
}
