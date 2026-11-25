package app.creatorhub;

import static org.junit.Assert.*;
import org.junit.Test;

public final class AccesoGoogleTest {
    @Test public void elAccesoPorNavegadorEsSoloDeDesarrolloEnNubeSinOAuth() {
        assertTrue(Nucleo.admiteAccesoNavegador(true, true, ""));
        assertFalse(Nucleo.admiteAccesoNavegador(false, true, ""));
        assertFalse(Nucleo.admiteAccesoNavegador(true, false, ""));
        assertFalse(Nucleo.admiteAccesoNavegador(true, true, "cliente-configurado"));
    }

    @Test public void compilacionSinClientePideConfigurarFirebaseAntesDeConsultarElDispositivo() {
        for (String cliente : new String[]{"", "   ", null}) {
            String mensaje = AccesoGoogle.impedimentoDeAcceso(cliente, () -> {
                throw new AssertionError("No hay un cliente configurado para consultar Play Services.");
            });
            assertTrue(mensaje.contains("Firebase"));
            assertTrue(mensaje.contains("paquete y su firma"));
            assertFalse(mensaje.contains("Servicios de Google Play"));
        }
    }

    @Test public void clienteConfiguradoDistingueLaDisponibilidadDePlayServices() {
        assertTrue(AccesoGoogle.impedimentoDeAcceso("cliente-de-prueba", () -> false)
                .contains("Revisa Servicios de Google Play"));
        assertNull(AccesoGoogle.impedimentoDeAcceso("cliente-de-prueba", () -> true));
    }
}
