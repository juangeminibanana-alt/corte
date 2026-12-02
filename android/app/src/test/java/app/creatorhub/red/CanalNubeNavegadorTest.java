package app.creatorhub.red;

import static org.junit.Assert.*;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

public final class CanalNubeNavegadorTest {
    private static final String APROBACION = SeguridadNube.ORIGEN + "/conectar-dispositivo?codigo=ABCD-2345";
    private final AtomicLong ahora = new AtomicLong(1_800_000_000L);
    private final BovedaDePrueba boveda = new BovedaDePrueba();
    private final ServidorDePrueba servidor = new ServidorDePrueba();

    private static final class BovedaDePrueba implements CanalNube.Boveda {
        final Map<String, String> guardado = new ConcurrentHashMap<>();
        public String leer(String nombre) { return guardado.get(nombre); }
        public void guardar(String nombre, String valor) { guardado.put(nombre, valor); }
        public void borrar(String nombre) { guardado.remove(nombre); }
    }

    private static JSONObject objeto(Object... campos) {
        JSONObject datos = new JSONObject();
        try {
            for (int i = 0; i < campos.length; i += 2) datos.put((String) campos[i], campos[i + 1]);
        } catch (JSONException e) { throw new AssertionError(e); }
        return datos;
    }

    private static String s256(String valor) {
        try {
            byte[] suma = MessageDigest.getInstance("SHA-256").digest(valor.getBytes(StandardCharsets.US_ASCII));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(suma);
        } catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
    }

    /** Comprueba el método, las claves JSON y la prueba S256 igual que el contrato de NativeAuth. */
    private final class ServidorDePrueba implements CanalNube.Transporte {
        final AtomicInteger inicios = new AtomicInteger();
        final AtomicInteger sondeos = new AtomicInteger();
        final String token = "corte_native_v1_" + s256("solo-existe-en-el-proceso-de-pruebas");
        volatile String desafio, id, verificador;
        String direccion = APROBACION;
        String titular = "persona-sintetica";
        int respuesta = 202;
        int respuestaInicio = 200;
        boolean pendienteInvalido;
        boolean sinRed;
        boolean tokenIncompleto;
        Runnable alIniciar = () -> {};
        Runnable alSondear = () -> {};

        public ClienteHub.Respuesta enviar(ClienteHub.Peticion p, String bearer) throws IOException {
            assertNull("El inicio y el sondeo no llevan bearer", bearer);
            assertEquals("POST", p.metodo);
            try {
                JSONObject entrada = new JSONObject(new String(p.cuerpo, StandardCharsets.UTF_8));
                if ("/api/native/auth/start".equals(p.ruta)) {
                    assertEquals(3, entrada.length());
                    assertEquals("android", entrada.getString("platform"));
                    assertFalse(entrada.getString("name").trim().isEmpty());
                    desafio = entrada.getString("code_challenge");
                    assertTrue(desafio.matches("[A-Za-z0-9_-]{43}"));
                    id = s256("Solicitud sintética " + inicios.incrementAndGet());
                    alIniciar.run();
                    if (respuestaInicio == 429) return responder(429, objeto("error", objeto("codigo", "demasiados_intentos")),
                            Collections.singletonMap("Retry-After", "900"));
                    return responder(200, objeto("request_id", id, "user_code", "ABCD-2345", "verification_uri", direccion,
                            "expires_in", 600, "interval", 3), Collections.emptyMap());
                }
                assertEquals("/api/native/auth/poll", p.ruta);
                assertEquals(2, entrada.length());
                assertEquals(id, entrada.getString("request_id"));
                verificador = entrada.getString("code_verifier");
                assertTrue(verificador.matches("[A-Za-z0-9._~-]{43,128}"));
                assertEquals(desafio, s256(verificador));
                sondeos.incrementAndGet();
                alSondear.run();
                if (sinRed) throw new IOException("Tiempo de espera simulado");
                if (respuesta == 200) {
                    return responder(200, objeto("estado", "autorizado", "token", tokenIncompleto ? "" : token, "device_id", "android-sintetico",
                            "expires_at", ahora.get() + 30 * 86400, "owner", objeto("uid", titular, "email", "qa@example.invalid")),
                            Collections.emptyMap());
                }
                if (respuesta == 202) return responder(202, pendienteInvalido ? new JSONObject() : objeto("estado", "pendiente"),
                        Collections.emptyMap());
                return responder(respuesta, objeto("error", objeto("codigo", "prueba")), Collections.singletonMap("Retry-After", "120"));
            } catch (JSONException e) { throw new AssertionError(e); }
        }

        private ClienteHub.Respuesta responder(int status, JSONObject cuerpo, Map<String, String> cabeceras) {
            return new ClienteHub.Respuesta(status, "application/json", cuerpo.toString().getBytes(StandardCharsets.UTF_8), cabeceras);
        }
    }

    @Test public void unaInstalacionAnteriorConservaSuSesionSoloEnSuOrigenOriginal() throws Exception {
        String historica = "corte.nube.dispositivo.v1";
        String token = "corte_native_v1_" + "h".repeat(43);
        String registro = objeto("token", token, "expires_at", ahora.get() + 3600).toString();
        boveda.guardar(historica, registro);
        CanalNube canal = abrir();
        boolean mismoOrigen = app.creatorhub.BuildConfig.ORIGEN_HISTORICO.equals(SeguridadNube.ORIGEN);
        assertEquals(mismoOrigen, canal.autenticado());
        if (!mismoOrigen) {
            String antes = "corte.nube.autorizacion.v2";
            boveda.guardar(antes, "pkce-del-otro-origen");
            assertNull(canal.urlNavegador());
            assertTrue(canal.iniciarNavegador());
            assertTrue(canal.urlNavegador().startsWith(SeguridadNube.ORIGEN + "/conectar-dispositivo?"));
            canal.cancelarNavegador();
            assertEquals("pkce-del-otro-origen", boveda.leer(antes));
            assertEquals(registro, boveda.leer(historica));
        }
    }

    private CanalNube abrir() { return new CanalNube(boveda, () -> {}, servidor, ahora::get); }

    @Test public void videosPorProductoYPortadaExigenGetYElAlcanceVigenteSinCopia() throws Exception {
        String scope = "e".repeat(64);
        String llave = SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1");
        boveda.guardar(llave, objeto("token", servidor.token, "expires_at", ahora.get() + 3600, "cache_scope", scope).toString());
        AtomicInteger lecturas = new AtomicInteger();
        String base = "/lan/v1/api/productos/501/videos-creadores";
        CanalNube canal = new CanalNube(boveda, () -> {}, (p, token) -> {
            assertEquals(servidor.token, token);
            assertEquals(scope, p.cabeceras.get("X-Corte-Cache-Scope"));
            assertEquals("GET", p.metodo);
            assertTrue(p.ruta.endsWith("?pagina=2"));
            lecturas.incrementAndGet();
            return new ClienteHub.Respuesta(200, "application/json", new byte[]{1, 2, 3}, Collections.emptyMap());
        }, ahora::get);
        for (String ruta : new String[]{base, base + "/302/portada"}) {
            assertEquals(409, canal.pedir(new ClienteHub.Peticion("GET", ruta)).codigo);
            assertEquals(409, canal.pedir(new ClienteHub.Peticion("GET", ruta).cabecera("X-Corte-Cache-Scope", "a".repeat(64))).codigo);
            assertEquals(405, canal.pedir(new ClienteHub.Peticion("POST", ruta).cabecera("X-Corte-Cache-Scope", scope)).codigo);
            assertEquals(422, canal.pedir(new ClienteHub.Peticion("GET", ruta + "?pagina=2&otra=1").cabecera("X-Corte-Cache-Scope", scope)).codigo);
            assertArrayEquals(new byte[]{1, 2, 3}, canal.pedir(new ClienteHub.Peticion("GET", ruta + "?pagina=2")
                    .cabecera("X-Corte-Cache-Scope", scope)).cuerpo);
        }
        assertEquals(2, lecturas.get());
        CanalNube sinRed = new CanalNube(boveda, () -> {}, (p, token) -> { throw new IOException("Sin red"); }, ahora::get);
        assertThrows(IOException.class, () -> sinRed.pedir(new ClienteHub.Peticion("GET", base).cabecera("X-Corte-Cache-Scope", scope)));
        CanalNube caducada = new CanalNube(boveda, () -> {}, (p, token) -> {
            ahora.addAndGet(3601);
            return new ClienteHub.Respuesta(200, "image/jpeg", new byte[]{7}, Collections.emptyMap());
        }, ahora::get);
        assertEquals(409, caducada.pedir(new ClienteHub.Peticion("GET", base + "/302/portada?pagina=1")
                .cabecera("X-Corte-Cache-Scope", scope)).codigo);
    }

    private boolean sondear(CanalNube canal) {
        ahora.addAndGet(3);
        return canal.sondearNavegador();
    }

    @Test public void reanudaConElMismoVerificadorTrasCerrarYConservaElGrantTrasOtroReinicio() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        assertEquals(APROBACION, canal.urlNavegador());
        assertTrue(sondear(canal));
        String prueba = servidor.verificador;
        String id = servidor.id;
        CanalNube reabierto = abrir();
        assertEquals(APROBACION, reabierto.urlNavegador());
        assertFalse(reabierto.autenticado());
        String dto = reabierto.estado().toString();
        assertFalse(dto.contains(prueba));
        assertFalse(dto.contains(id));
        reabierto.iniciarNavegador();
        assertEquals(1, servidor.inicios.get());
        servidor.respuesta = 200;
        assertFalse(sondear(reabierto));
        assertEquals(prueba, servidor.verificador);
        assertTrue(reabierto.autenticado());
        assertFalse(reabierto.estado().toString().contains(servidor.token));
        assertFalse(reabierto.estado().toString().contains(servidor.titular));
        CanalNube conSesion = abrir();
        assertTrue(conSesion.autenticado());
        assertNull(conSesion.urlNavegador());
        assertEquals(2, servidor.sondeos.get());
    }

    @Test public void timeoutYFalloTemporalConservanElIntentoYElLimiteDelServidor() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        servidor.sinRed = true;
        assertTrue(sondear(canal));
        assertEquals(1, servidor.sondeos.get());
        servidor.sinRed = false;
        servidor.respuesta = 503;
        ahora.addAndGet(120);
        assertTrue(canal.sondearNavegador());
        assertEquals(2, servidor.sondeos.get());
        servidor.respuesta = 429;
        ahora.addAndGet(120);
        assertTrue(canal.sondearNavegador());
        assertTrue("Retry-After no puede truncarse a un minuto", canal.esperaSondeoNavegadorMs() >= 120_000);
        assertTrue(canal.sondearNavegador());
        assertEquals("Un sondeo temprano no debe llegar al transporte", 3, servidor.sondeos.get());
        ahora.addAndGet(120);
        servidor.respuesta = 200;
        assertFalse(canal.sondearNavegador());
        assertTrue(canal.autenticado());
        assertEquals(1, servidor.inicios.get());
    }

    @Test public void elLimiteDeInicioDeQuinceMinutosEsIndependienteDeLosDiezDelCodigo() throws Exception {
        CanalNube canal = abrir();
        servidor.respuestaInicio = 429;
        assertThrows(IOException.class, canal::iniciarNavegador);
        servidor.respuestaInicio = 200;
        ahora.addAndGet(601);
        assertThrows(IOException.class, canal::iniciarNavegador);
        CanalNube reabierto = abrir();
        ahora.addAndGet(298);
        assertThrows(IOException.class, reabierto::iniciarNavegador);
        assertEquals(1, servidor.inicios.get());
        ahora.incrementAndGet();
        assertTrue(reabierto.iniciarNavegador());
        assertEquals(2, servidor.inicios.get());
    }

    @Test public void reabrirTrasElLimiteDeSondeoEsperaLosSegundosRestantes() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        servidor.respuesta = 429;
        assertTrue(sondear(canal));
        ahora.addAndGet(45);
        CanalNube reabierto = abrir();
        assertEquals(75_000L, reabierto.esperaSondeoNavegadorMs());
        assertTrue(reabierto.sondearNavegador());
        assertEquals(1, servidor.sondeos.get());
        ahora.addAndGet(75);
        servidor.respuesta = 200;
        assertFalse(reabierto.sondearNavegador());
        assertTrue(reabierto.autenticado());
        assertEquals(2, servidor.sondeos.get());
    }

    @Test public void un202SinEstadoAdvierteElProblemaYPermiteContinuarLaMismaSolicitud() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        servidor.pendienteInvalido = true;
        assertTrue(sondear(canal));
        assertFalse(canal.estado().optString("error").trim().isEmpty());
        assertEquals(APROBACION, canal.urlNavegador());
        assertFalse(canal.autenticado());
        servidor.pendienteInvalido = false;
        ahora.addAndGet(60);
        assertTrue(canal.sondearNavegador());
        assertFalse(canal.estado().has("error"));
        servidor.respuesta = 200;
        ahora.addAndGet(60);
        assertFalse(canal.sondearNavegador());
        assertTrue(canal.autenticado());
        assertEquals(1, servidor.inicios.get());
    }

    @Test public void vencimientoDescartaElPendienteAntesDeContactarAlServidor() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        ahora.addAndGet(601);
        assertFalse(canal.sondearNavegador());
        assertEquals(0, servidor.sondeos.get());
        assertFalse(canal.autenticado());
        assertNull(abrir().urlNavegador());
    }

    @Test public void rechazoCaducidadYEntregaConsumidaRequierenUnaNuevaAutorizacion() throws Exception {
        for (int codigo : new int[]{401, 403, 409, 410}) {
            CanalNube canal = abrir();
            canal.iniciarNavegador();
            servidor.respuesta = codigo;
            assertFalse("HTTP " + codigo, sondear(canal));
            assertFalse(canal.autenticado());
            assertTrue(canal.estado().has("error"));
            assertNull(abrir().urlNavegador());
        }
    }

    @Test public void elGrantDeOtroTitularConservaLaCopiaYNoInstalaUnaSesion() throws Exception {
        boveda.guardar("corte.nube.propietario.v1", "original");
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        servidor.respuesta = 200;
        assertFalse(sondear(canal));
        assertFalse(canal.autenticado());
        assertNull(abrir().urlNavegador());
        assertNull(boveda.leer(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1")));
        assertEquals("original", boveda.leer("corte.nube.propietario.v1"));
        assertTrue(canal.estado().has("error"));
    }

    @Test public void unaRespuestaDeInicioConCodigoDistintoNoAbreElNavegador() throws Exception {
        servidor.direccion = SeguridadNube.ORIGEN + "/conectar-dispositivo?codigo=EFGH-6789";
        CanalNube canal = abrir();
        try { canal.iniciarNavegador(); } catch (IOException esperado) { /* El transporte rechaza la respuesta. */ }
        assertNull(canal.urlNavegador());
        assertNull(abrir().urlNavegador());
        assertFalse(canal.autenticado());
        assertEquals(0, servidor.sondeos.get());
    }

    @Test public void unaRespuestaAutorizadaSinTokenNoOtorgaAccesoNiSeGuarda() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        servidor.respuesta = 200;
        servidor.tokenIncompleto = true;
        assertFalse(sondear(canal));
        assertFalse(canal.autenticado());
        assertNull(boveda.leer(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1")));
        assertTrue(canal.estado().has("error"));
    }

    @Test public void unPendienteHistoricoNoPuedeReemplazarLaSolicitudActual() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        boveda.guardar(SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v1"), objeto("user_code", "EFGH-6789", "verification_uri", "anterior").toString());
        CanalNube reabierto = abrir();
        assertEquals(APROBACION, reabierto.urlNavegador());
        assertNull(boveda.leer(SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v1")));
        servidor.respuesta = 200;
        assertFalse(sondear(reabierto));
        assertTrue(abrir().autenticado());
    }

    @Test public void variasPulsacionesCreanSoloUnaSolicitud() throws Exception {
        CanalNube canal = abrir();
        ExecutorService hilos = Executors.newFixedThreadPool(2);
        CountDownLatch inicio = new CountDownLatch(1);
        try {
            java.util.concurrent.Callable<Void> pulsar = () -> { inicio.await(); canal.iniciarNavegador(); return null; };
            Future<Void> primero = hilos.submit(pulsar);
            Future<Void> segundo = hilos.submit(pulsar);
            inicio.countDown();
            primero.get(5, TimeUnit.SECONDS);
            segundo.get(5, TimeUnit.SECONDS);
            assertEquals(1, servidor.inicios.get());
            assertEquals(APROBACION, canal.urlNavegador());
        } finally { hilos.shutdownNow(); }
    }

    private Runnable esperarRespuesta(CountDownLatch enRed, CountDownLatch responder) {
        return () -> {
            enRed.countDown();
            try { assertTrue(responder.await(5, TimeUnit.SECONDS)); }
            catch (InterruptedException e) { throw new AssertionError(e); }
        };
    }

    @Test public void cancelarMientrasIniciaDescartaElCodigoQueLlegaDespues() throws Exception {
        CanalNube canal = abrir();
        CountDownLatch enRed = new CountDownLatch(1), responder = new CountDownLatch(1);
        servidor.alIniciar = esperarRespuesta(enRed, responder);
        ExecutorService hilo = Executors.newSingleThreadExecutor();
        try {
            Future<Void> inicio = hilo.submit(() -> { canal.iniciarNavegador(); return null; });
            assertTrue(enRed.await(5, TimeUnit.SECONDS));
            canal.cancelarNavegador();
            responder.countDown();
            inicio.get(5, TimeUnit.SECONDS);
            assertNull(canal.urlNavegador());
            assertNull(abrir().urlNavegador());
            assertFalse(canal.autenticado());
        } finally {
            responder.countDown();
            hilo.shutdownNow();
        }
    }

    @Test public void cancelarDescartaUnGrantTardioSinRomperElNuevoIntento() throws Exception {
        CanalNube canal = abrir();
        canal.iniciarNavegador();
        servidor.respuesta = 200;
        CountDownLatch enRed = new CountDownLatch(1), responder = new CountDownLatch(1);
        servidor.alSondear = esperarRespuesta(enRed, responder);
        ExecutorService hilo = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> tardio = hilo.submit(() -> sondear(canal));
            assertTrue(enRed.await(5, TimeUnit.SECONDS));
            canal.cancelarNavegador();
            canal.iniciarNavegador();
            assertEquals(2, servidor.inicios.get());
            responder.countDown();
            tardio.get(5, TimeUnit.SECONDS);
            assertFalse(canal.autenticado());
            assertEquals(APROBACION, abrir().urlNavegador());
            servidor.alSondear = () -> {};
            assertFalse(sondear(canal));
            assertTrue(abrir().autenticado());
        } finally {
            responder.countDown();
            hilo.shutdownNow();
        }
    }
}
