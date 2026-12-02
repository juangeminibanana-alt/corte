package app.creatorhub.red;

import app.creatorhub.datos.AlmacenSeguro;
import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.function.LongSupplier;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONException;
import org.json.JSONObject;

/** HTTPS de sistema y sesión propia del dispositivo. Ninguna credencial cruza el puente JavaScript. */
public final class CanalNube {
    private static final String ENTRADA = SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1");
    private static final String PENDIENTE = SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v1");
    private static final String PROPIETARIO = "corte.nube.propietario.v1";
    private static final String SOLICITUD = SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v2");
    private static final int MAX_RETRY_AFTER = 86_400;
    private static final String VENCIDA = "El código venció. Vuelve a iniciar la conexión con Google.";

    interface Boveda {
        String leer(String nombre);
        void guardar(String nombre, String valor) throws GeneralSecurityException, IOException;
        void borrar(String nombre);
    }
    interface Transporte { ClienteHub.Respuesta enviar(ClienteHub.Peticion p, String token) throws IOException; }

    private final Boveda almacen;
    private final Transporte transporte;
    private final LongSupplier reloj;
    private SolicitudNavegador navegador;
    private Object preparandoNavegador;
    private SolicitudNavegador consultando;
    private long siguienteConsulta, nuevoInicioDesde;
    private int demoraRed;
    private boolean cerrando;
    private final Runnable avisar;
    private JSONObject credencial;
    private Object intentoGoogle;
    private boolean cargada;
    private volatile boolean conectado;
    private volatile String error;

    public CanalNube(AlmacenSeguro seguro, Runnable avisar) {
        this(new Boveda() {
            public String leer(String nombre) { return seguro.leer(nombre); }
            public void guardar(String nombre, String valor) throws GeneralSecurityException, IOException { seguro.guardar(nombre, valor); }
            public void borrar(String nombre) { seguro.borrar(nombre); }
        }, avisar, CanalNube::enviarHttps, () -> System.currentTimeMillis() / 1000L);
    }
    CanalNube(Boveda almacen, Runnable avisar, Transporte transporte, LongSupplier relojSegundos) {
        this.almacen = almacen;
        this.avisar = avisar;
        this.transporte = transporte;
        this.reloj = relojSegundos;
    }

    private synchronized void cargar() {
        if (cargada) return;
        cargada = true;
        try {
            String c = almacen.leer(ENTRADA);
            if (c != null) {
                JSONObject o = new JSONObject(c);
                if (SeguridadNube.tokenValido(o.optString("token"))) credencial = o;
            }
        } catch (JSONException e) { credencial = null; }
        // Una solicitud antigua del navegador nunca sustituye a una sesión de dispositivo vigente.
        if (almacen.leer(PENDIENTE) != null) almacen.borrar(PENDIENTE);
        String guardada = almacen.leer(SOLICITUD);
        if (guardada == null) return;
        try {
            JSONObject dato = new JSONObject(guardada);
            long ahora = ahora();
            if (dato.has("inicio_desde")) {
                long desde = dato.optLong("inicio_desde");
                if (desde > ahora && desde <= ahora + MAX_RETRY_AFTER) nuevoInicioDesde = desde;
            } else if (credencial == null || credencial.optLong("expires_at") <= ahora) {
                navegador = SolicitudNavegador.leer(dato, ahora);
                demoraRed = navegador.intervalo;
                siguienteConsulta = Math.min(navegador.vence, dato.optLong("sondeo_desde", 0));
            }
        } catch (JSONException e) { error = "El acceso del navegador ya no está disponible. Vuelve a conectar."; }
        if (navegador == null && nuevoInicioDesde == 0) almacen.borrar(SOLICITUD);
    }

    public synchronized boolean autenticado() {
        cargar();
        return credencial != null && credencial.optLong("expires_at", 0) > ahora();
    }
    public boolean conectado() { return conectado && autenticado(); }
    public synchronized String alcanceGuardado() {
        String scope = autenticado() ? credencial.optString("cache_scope") : "";
        return scope.matches("[a-f0-9]{64}") ? scope : null;
    }

    private synchronized void recordarAlcance(String token, JSONObject revision) throws IOException {
        if (credencial == null || !token.equals(credencial.optString("token")) || revision == null) return;
        String scope = revision.optString("cache_scope");
        if (revision.isNull("cache_scope")) scope = revision.optString("owner_scope");
        if (!scope.matches("[a-f0-9]{64}")) scope = "";
        if (scope.equals(credencial.optString("cache_scope"))) return;
        try {
            JSONObject actualizada = new JSONObject(credencial.toString());
            if (scope.isEmpty()) actualizada.remove("cache_scope"); else actualizada.put("cache_scope", scope);
            almacen.guardar(ENTRADA, actualizada.toString());
            credencial = actualizada;
        } catch (JSONException | GeneralSecurityException e) { throw new IOException("No pudimos conservar la sesión.", e); }
    }
    public void desconectado() { conectado = false; }
    public synchronized JSONObject estado() {
        cargar();
        depurarVencida();
        boolean conectando = intentoGoogle != null || preparandoNavegador != null || navegador != null;
        if (credencial != null && !autenticado() && !conectando && error == null)
            error = "Tu sesión venció. Vuelve a entrar con Google.";
        JSONObject o = new JSONObject();
        try {
            o.put("authenticated", autenticado()).put("connected", conectado()).put("offline", !conectado())
                    .put("connecting", conectando).put("browser_pending", navegador != null);
            if (navegador != null) o.put("user_code", navegador.codigo);
            if (error != null) o.put("error", error);
        } catch (JSONException e) { /* campos fijos */ }
        return o;
    }

    /** Una sola selección por proceso. La marca sólo vive en memoria y nunca se transmite. */
    public synchronized Object comenzarGoogle() {
        cargar();
        depurarVencida();
        if (autenticado() || cerrando || intentoGoogle != null || preparandoNavegador != null || navegador != null) return null;
        error = null;
        return intentoGoogle = new Object();
    }

    public synchronized boolean vigente(Object intento) {
        return intento != null && intentoGoogle == intento;
    }

    public void terminarGoogle(Object intento, String mensaje) {
        synchronized (this) {
            if (!vigente(intento)) return;
            intentoGoogle = null;
            error = mensaje;
        }
        avisar.run();
    }

    /** Recibe la identidad recién confirmada por Firebase y guarda sólo la credencial propia de CUTGC. */
    public void intercambiarGoogle(Object intento, String idToken) {
        String fallo = null;
        try {
            if (!vigente(intento)) return;
            JSONObject cuerpo = new JSONObject().put("id_token", idToken).put("device_name", "CUTGC para Android");
            ClienteHub.Respuesta r = transporte.enviar(new ClienteHub.Peticion("POST", "/api/native/auth/google")
                    .cuerpo(cuerpo.toString().getBytes(StandardCharsets.UTF_8)).limite(32 * 1024), null);
            if (r.codigo != 200) {
                fallo = r.codigo == 403 ? "Esta cuenta de Google no tiene acceso a CUTGC."
                        : r.codigo == 429 ? "Espera un momento y vuelve a entrar con Google."
                        : "No pudimos confirmar el acceso. Vuelve a seleccionar tu cuenta de Google.";
                return;
            }
            synchronized (this) {
                if (vigente(intento)) fallo = guardarGrant(r.json());
            }
        } catch (IOException e) {
            fallo = "No pudimos completar el acceso. Comprueba tu conexión y vuelve a intentarlo.";
        } catch (JSONException | GeneralSecurityException e) {
            fallo = "No pudimos guardar la sesión de CUTGC. Vuelve a intentarlo.";
        } finally {
            terminarGoogle(intento, fallo);
        }
    }

    /** Ambos canales confirman el mismo contrato. El alcance inicial se valida después con /api/native/session. */
    private String guardarGrant(JSONObject o) throws JSONException, GeneralSecurityException, IOException {
        JSONObject owner = o == null ? null : o.optJSONObject("owner");
        Object valorUid = owner == null ? null : owner.opt("uid");
        if (!(valorUid instanceof String) || ((String) valorUid).isEmpty() || ((String) valorUid).length() > 128
                || !"autorizado".equals(o.optString("estado")) || !SeguridadNube.tokenValido(o.optString("token"))
                || !(o.opt("device_id") instanceof String) || !o.getString("device_id").matches("[A-Za-z0-9_-]{1,128}")
                || o.optLong("expires_at") <= ahora()) throw new JSONException("Credencial inválida");
        String uid = (String) valorUid;
        String previo = almacen.leer(PROPIETARIO);
        if (previo == null && credencial != null) previo = credencial.optString("owner_uid", null);
        if (previo != null && !previo.equals(uid))
            return "Esta copia y sus cambios pertenecen a otra cuenta. Selecciona la cuenta original.";
        JSONObject nueva = new JSONObject().put("token", o.getString("token")).put("device_id", o.getString("device_id"))
                .put("expires_at", o.getLong("expires_at")).put("owner_uid", uid);
        if (almacen.leer(PROPIETARIO) == null) almacen.guardar(PROPIETARIO, uid);
        almacen.guardar(ENTRADA, nueva.toString());
        credencial = nueva;
        conectado = true;
        return null;
    }

    /** En IO. Solo el creador de una solicitud nueva debe abrir automáticamente el navegador. */
    public boolean iniciarNavegador() throws IOException {
        Object generacion = new Object();
        synchronized (this) {
            cargar();
            depurarVencida();
            if (cerrando || autenticado() || intentoGoogle != null || preparandoNavegador != null || navegador != null) return false;
            if (nuevoInicioDesde > ahora()) throw new IOException("Espera un momento antes de solicitar otro código.");
            preparandoNavegador = generacion;
            error = null;
        }
        try {
            String verificador = SeguridadNube.nuevoVerificador();
            JSONObject cuerpo = new JSONObject().put("platform", "android").put("name", "CUTGC para Android")
                    .put("code_challenge", SeguridadNube.reto(verificador));
            ClienteHub.Respuesta r = autorizar("/api/native/auth/start", cuerpo);
            synchronized (this) {
                if (preparandoNavegador != generacion) return false;
                if (r.codigo != 200) {
                    if (r.codigo == 429) {
                        nuevoInicioDesde = ahora() + demoraServidor(r, 3);
                        almacen.guardar(SOLICITUD, new JSONObject().put("inicio_desde", nuevoInicioDesde).toString());
                    }
                    throw new IOException(r.codigo == 429 ? "Espera un momento antes de solicitar otro código."
                            : "No pudimos iniciar el acceso en el navegador. Vuelve a intentarlo.");
                }
                SolicitudNavegador nueva = SolicitudNavegador.desdeServidor(r.json(), verificador, ahora());
                almacen.guardar(SOLICITUD, nueva.serializar().toString());
                navegador = nueva;
                demoraRed = nueva.intervalo;
                siguienteConsulta = 0;
                return true;
            }
        } catch (GeneralSecurityException | JSONException e) {
            return falloInicio(generacion, "No pudimos preparar una autorización válida para el navegador.");
        } catch (IOException e) {
            synchronized (this) {
                return falloInicio(generacion, nuevoInicioDesde > ahora() ? "Espera un momento antes de solicitar otro código."
                        : "No pudimos iniciar el acceso en el navegador. Comprueba tu conexión y vuelve a intentarlo.");
            }
        } finally {
            synchronized (this) { if (preparandoNavegador == generacion) preparandoNavegador = null; }
            avisar.run();
        }
    }

    private synchronized boolean falloInicio(Object generacion, String mensaje) throws IOException {
        if (preparandoNavegador != generacion) return false;
        error = mensaje;
        throw new IOException(mensaje);
    }

    public synchronized String urlNavegador() {
        cargar();
        depurarVencida();
        return navegador == null ? null : SeguridadNube.urlVerificacion(navegador.codigo);
    }

    public synchronized long esperaSondeoNavegadorMs() {
        cargar();
        depurarVencida();
        if (navegador == null) return 0;
        long restante = Math.max(0, Math.min(navegador.vence, siguienteConsulta) - ahora());
        return (consultando != null ? Math.max(1, restante) : restante) * 1000L;
    }

    /** En IO. Una sola consulta y ninguna espera de hilo. True significa que todavía se puede reanudar. */
    public boolean sondearNavegador() {
        final SolicitudNavegador actual;
        synchronized (this) {
            cargar();
            depurarVencida();
            if (navegador == null) return false;
            if (consultando != null || ahora() < siguienteConsulta) return true;
            actual = consultando = navegador;
            siguienteConsulta = ahora() + actual.intervalo;
        }
        ClienteHub.Respuesta respuesta = null;
        try {
            respuesta = autorizar("/api/native/auth/poll", actual.peticionSondeo());
        } catch (IOException e) { /* La solicitud cifrada sigue vigente hasta su caducidad. */ }
        synchronized (this) {
            if (consultando == actual) consultando = null;
            depurarVencida();
            if (navegador != actual) return navegador != null;
            resolverSondeo(actual, respuesta);
        }
        avisar.run();
        synchronized (this) { return navegador != null; }
    }

    private void resolverSondeo(SolicitudNavegador actual, ClienteHub.Respuesta r) {
        if (r == null || r.codigo >= 500) {
            demoraRed = Math.min(60, Math.max(actual.intervalo, demoraRed * 2));
            siguienteConsulta = ahora() + demoraRed;
            error = "Sin conexión con CUTGC. Volveremos a comprobar la autorización.";
            return;
        }
        demoraRed = actual.intervalo;
        if (r.codigo == 202) {
            siguienteConsulta = ahora() + actual.intervalo;
            JSONObject progreso = r.json();
            error = progreso != null && "pendiente".equals(progreso.optString("estado")) ? null
                    : "El servidor no confirmó el estado de la autorización. Volveremos a comprobarlo.";
            return;
        }
        if (r.codigo == 429) {
            siguienteConsulta = Math.min(actual.vence, ahora() + demoraServidor(r, actual.intervalo));
            try {
                almacen.guardar(SOLICITUD, actual.serializar().put("sondeo_desde", siguienteConsulta).toString());
                error = null;
            } catch (GeneralSecurityException | JSONException | IOException e) {
                error = "No pudimos guardar el tiempo de espera. Mantén abierta la aplicación para completar el acceso.";
            }
            return;
        }
        if (r.codigo == 200) {
            try { error = guardarGrant(r.json()); }
            catch (JSONException e) { error = "El servidor no confirmó una sesión válida. Vuelve a conectar."; }
            catch (GeneralSecurityException | IOException e) { error = "No pudimos guardar la sesión. Vuelve a conectar."; }
        } else if (r.codigo == 410) error = VENCIDA;
        else if (r.codigo == 403) error = "No se autorizó el acceso de este dispositivo con esa cuenta.";
        else if (r.codigo == 409) error = "La autorización ya se entregó. Inicia otra conexión.";
        else error = "No se pudo completar la autorización. Vuelve a conectar.";
        descartarNavegador();
    }

    private static int demoraServidor(ClienteHub.Respuesta r, int minimo) {
        try {
            long segundos = Long.parseLong(r.cabecera("Retry-After"));
            return (int) Math.max(minimo, Math.min(MAX_RETRY_AFTER, segundos));
        } catch (NumberFormatException e) { return minimo; }
    }

    public void cancelarNavegador() {
        synchronized (this) {
            cargar();
            if (navegador == null && preparandoNavegador == null) return;
            descartarNavegador();
            error = null;
        }
        avisar.run();
    }

    private void depurarVencida() {
        long ahora = ahora();
        if (navegador != null && (ahora >= navegador.vence || navegador.vence > ahora + SolicitudNavegador.MAX_EDAD)) {
            descartarNavegador();
            error = VENCIDA;
        }
    }

    private void descartarNavegador() {
        preparandoNavegador = null;
        consultando = null;
        if (navegador != null) almacen.borrar(SOLICITUD);
        navegador = null;
        siguienteConsulta = 0;
    }

    private ClienteHub.Respuesta autorizar(String ruta, JSONObject cuerpo) throws IOException {
        return transporte.enviar(new ClienteHub.Peticion("POST", ruta)
                .cuerpo(cuerpo.toString().getBytes(StandardCharsets.UTF_8)).lectura(8000).limite(32 * 1024), null);
    }

    public void cerrar() {
        synchronized (this) {
            if (cerrando) return;
            cargar();
            cerrando = true;
            intentoGoogle = null;
            descartarNavegador();
        }
        try { if (autenticado()) pedir(new ClienteHub.Peticion("POST", "/api/native/devices/self/revoke")
                .cuerpo("{}".getBytes(StandardCharsets.UTF_8)).lectura(8000)); }
        catch (IOException e) { /* La salida local siempre ocurre; el token tiene caducidad en el servidor. */ }
        finally {
            synchronized (this) { credencial = null; conectado = false; error = null; cerrando = false; almacen.borrar(ENTRADA); }
            avisar.run();
        }
    }

    public ClienteHub.Respuesta pedir(ClienteHub.Peticion p) throws IOException {
        final String ruta;
        try { ruta = SeguridadNube.rutaRemota(p.ruta); }
        catch (IllegalArgumentException e) { throw new IOException("Ruta no permitida.", e); }
        boolean videosCreadores = SeguridadNube.esRutaVideosCreadores(ruta);
        String alcance = p.cabeceras.get("X-Corte-Cache-Scope");
        if (videosCreadores) {
            if (!"GET".equals(p.metodo)) return falloVideos(405, "metodo_no_permitido", "Sólo se admite la consulta del producto.");
            int consulta = ruta.indexOf('?');
            if (consulta >= 0 && !ruta.substring(consulta + 1).matches("pagina=[1-9][0-9]*"))
                return falloVideos(422, "parametros_invalidos", "Revisa la página solicitada.");
            if (alcance == null || !alcance.equals(alcanceGuardado()))
                return falloVideos(409, "cuenta_cambio_sin_aplicar", "Actualiza la cuenta conectada.");
        }
        if ("POST".equals(p.metodo) && "/api/cloud/import".equals(ruta)
                && !p.cabeceras.containsKey("X-Corte-Expected-Creator")) {
            ClienteHub.Respuesta sesion = pedir(new ClienteHub.Peticion("GET", "/api/native/session"));
            if (sesion.codigo != 200) return sesion;
            JSONObject identidad = sesion.json();
            String oid = identidad == null ? "" : identidad.optString("tiktok_open_id");
            if (!oid.matches("[!-~]{1,256}")) {
                return new ClienteHub.Respuesta(409, "application/json", ("{\"error\":{\"codigo\":\"cuenta_cambio_sin_importar\","
                        + "\"mensaje\":\"Conecta primero tu cuenta de TikTok antes de importar la organización.\"}}")
                        .getBytes(StandardCharsets.UTF_8), new java.util.LinkedHashMap<>());
            }
            p.cabecera("X-Corte-Expected-Creator", oid);
        }
        final String token;
        synchronized (this) { if (!autenticado()) throw new ClienteHub.SinConexion("Vuelve a conectar tu cuenta de Google."); token = credencial.optString("token"); }
        try {
            ClienteHub.Respuesta r = transporte.enviar(p, token);
            if (videosCreadores && r.codigo != 401 && !alcance.equals(alcanceGuardado()))
                return falloVideos(409, "cuenta_cambio_sin_aplicar", "Actualiza la cuenta conectada.");
            if (r.codigo == 200 && ("/api/native/session".equals(ruta) || "/api/cloud/revision".equals(ruta))) {
                recordarAlcance(token, r.json());
            }
            if (r.codigo == 401) {
                boolean invalidada = false;
                synchronized (this) {
                    if (credencial != null && token.equals(credencial.optString("token"))) {
                        credencial = null; conectado = false; error = "Tu sesión venció. Vuelve a entrar con Google.";
                        almacen.borrar(ENTRADA); invalidada = true;
                    }
                }
                if (invalidada) avisar.run();
            } else if (r.codigo < 500 && (r.codigo < 300 || r.codigo >= 400)) conectado = true;
            return r;
        } catch (IOException e) { conectado = false; throw e; }
    }

    private static ClienteHub.Respuesta falloVideos(int codigo, String error, String mensaje) {
        String json = "{\"error\":{\"codigo\":\"" + error + "\",\"mensaje\":\"" + mensaje + "\"}}";
        return new ClienteHub.Respuesta(codigo, "application/json", json.getBytes(StandardCharsets.UTF_8),
                java.util.Collections.emptyMap());
    }

    private static ClienteHub.Respuesta enviarHttps(ClienteHub.Peticion p, String token) throws IOException {
        String ruta;
        try { ruta = SeguridadNube.rutaRemota(p.ruta); } catch (IllegalArgumentException e) { throw new IOException("Ruta no permitida.", e); }
        HttpsURLConnection c = (HttpsURLConnection) new URL(SeguridadNube.ORIGEN + ruta).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setConnectTimeout(ClienteHub.CONEXION_MS);
        c.setReadTimeout(p.lecturaMs);
        c.setRequestProperty("Origin", SeguridadNube.ORIGEN);
        c.setRequestProperty("X-CH-Hub", "1");
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        if (p.enCurso != null) p.enCurso.set(c);
        try { return ClienteHub.intercambiar(c, p); }
        catch (IOException e) { c.disconnect(); throw e; }
        finally { if (p.enCurso != null) p.enCurso.compareAndSet(c, null); }
    }

    private long ahora() { return reloj.getAsLong(); }
}
