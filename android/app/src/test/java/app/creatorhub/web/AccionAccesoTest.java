package app.creatorhub.web;

import static org.junit.Assert.*;
import org.junit.Test;

public final class AccionAccesoTest {
    @Test public void elSelectorExistenteSoloRecibeIniciar() {
        for (String cuerpo : new String[]{null, "", " {}", "{}"}) {
            assertEquals(PuenteJs.AccionAcceso.INICIAR, PuenteJs.accionAcceso(cuerpo, false));
        }
        assertNull(PuenteJs.accionAcceso("{\"reabrir\":true}", false));
        assertNull(PuenteJs.accionAcceso("{\"cancelar\":true}", false));
    }

    @Test public void elPuenteAdmiteOperacionesExactasSinUrlsNiIdentificadores() {
        assertEquals(PuenteJs.AccionAcceso.REABRIR, PuenteJs.accionAcceso("{\"reabrir\":true}", true));
        assertEquals(PuenteJs.AccionAcceso.CANCELAR, PuenteJs.accionAcceso("{\"cancelar\":true}", true));
        for (String cuerpo : new String[]{"[]", "{", "{} otro", "{\"url\":\"https://example.invalid\"}",
                "{\"cancelar\":true,\"reabrir\":true}", "{\"reabrir\":false}", "{\"reabrir\":\"true\"}"}) {
            assertNull(PuenteJs.accionAcceso(cuerpo, true));
        }
    }
}
