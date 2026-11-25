package app.creatorhub.qa;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.ContextWrapper;
import android.os.Bundle;
import app.creatorhub.Nucleo;
import app.creatorhub.datos.ColaOps;
import app.creatorhub.datos.CopiaSinConexion;
import app.creatorhub.datos.AlmacenSeguro;
import app.creatorhub.datos.MigracionNube;
import app.creatorhub.red.CanalNube;
import app.creatorhub.red.SeguridadNube;
import app.creatorhub.red.PoliticaCacheImagenes;
import app.creatorhub.red.ControlPrecargaImagenes;
import app.creatorhub.red.ClienteHub;
import app.creatorhub.web.ProxyHub;
import app.creatorhub.web.ProxyHubQa;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.zip.GZIPOutputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/** Runner del framework Android sin JUnit, dependencias, interfaz ni red. Todo vive en la cache de su APK QA. */
public final class PruebasNube extends Instrumentation {
    @Override public void onCreate(Bundle argumentos) { super.onCreate(argumentos); start(); }

    @Override public void onStart() {
        Bundle resultado = new Bundle();
        try {
            probar();
            resultado.putString("native_checks", "PASS: Keystore, acceso Google, PKCE de navegador con restauracion, rutas, fsync, deduplicacion, UTF8, archivo SHA256, defer, DTO limpio, ETag, fallback ProxyHub404/429/503, reintentos acotados y ficha/SKU/galeria/query/snapshot sin recortes");
            resultado.putBoolean("production_data_touched", false);
            finish(Activity.RESULT_OK, resultado);
        } catch (Throwable e) {
            resultado.putString("native_checks", "FAIL: " + e.getClass().getSimpleName() + (e instanceof AssertionError ? " / " + e.getMessage() : ""));
            for (StackTraceElement paso : e.getStackTrace()) {
                if (paso.getClassName().startsWith("app.creatorhub.")) {
                    resultado.putString("native_failure_at", paso.toString());
                    break;
                }
            }
            finish(Activity.RESULT_CANCELED, resultado);
        }
    }

    private void probar() throws Exception {
        Context original = getTargetContext();
        comprobar("app.creatorhub.qa".equals(original.getPackageName()), "Paquete de QA separado");
        final File archivos = new File(original.getCacheDir(), "qa-nube-" + UUID.randomUUID());
        comprobar(archivos.mkdirs(), "Carpeta aislada");
        Context aislado = new ContextWrapper(original) {
            @Override public File getFilesDir() { return archivos; }
            @Override public Context getApplicationContext() { return this; }
        };
        try { SeguridadNube.rutaRemota("/api/native/%73ession"); throw new AssertionError("Ruta privada codificada"); }
        catch (IllegalArgumentException esperado) { }
        AlmacenSeguro seguro = new AlmacenSeguro(aislado);
        seguro.borrar(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1"));
        seguro.borrar(SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v1"));
        String verifier = "verificador-sintetico-de-la-version-anterior";
        JSONObject pendiente = new JSONObject().put("request_id", "qa-pedido-sintetico").put("code_verifier", verifier)
                .put("user_code", "ABCD-EFGH").put("verification_uri", SeguridadNube.ORIGEN + "/conectar-dispositivo?codigo=ABCD-EFGH")
                .put("expires_at", System.currentTimeMillis() / 1000L + 600);
        seguro.guardar(SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v1"), pendiente.toString());
        String cifrado = aislado.getSharedPreferences("creatorhub_seguro", Context.MODE_PRIVATE).getString(SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v1"), "");
        comprobar(!cifrado.isEmpty() && !cifrado.contains(verifier), "Verifier cifrado en reposo");
        CanalNube acceso = new CanalNube(new AlmacenSeguro(aislado), () -> { });
        JSONObject publico = acceso.estado();
        comprobar(!publico.has("pending") && !publico.optBoolean("authenticated") && !publico.toString().contains(verifier)
                && seguro.leer(SeguridadNube.claveDelOrigen("corte.nube.autorizacion.v1")) == null, "Una instalación previa abandona sólo la autorización del navegador");
        Object primero = acceso.comenzarGoogle();
        comprobar(primero != null && acceso.comenzarGoogle() == null && acceso.estado().optBoolean("connecting"), "Un único selector por solicitud");
        acceso.terminarGoogle(primero, null);
        Object segundo = acceso.comenzarGoogle();
        acceso.terminarGoogle(primero, "Error obsoleto");
        comprobar(acceso.vigente(segundo) && !acceso.estado().has("error"), "Respuesta antigua no cancela el nuevo selector");
        acceso.terminarGoogle(segundo, "Error de prueba");
        comprobar(!acceso.estado().optBoolean("connecting") && acceso.estado().has("error"), "Se puede volver a entrar tras fallo nativo");
        String marcaToken = "corte_native_v1_" + "A".repeat(43);
        JSONObject sesionPrevia = new JSONObject().put("token", marcaToken).put("device_id", "sintetico")
                .put("expires_at", System.currentTimeMillis() / 1000L + 600).put("owner_uid", "cuenta-de-prueba");
        seguro.guardar(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1"), sesionPrevia.toString());
        CanalNube conSesion = new CanalNube(new AlmacenSeguro(aislado), () -> { });
        comprobar(conSesion.autenticado() && conSesion.comenzarGoogle() == null && !conSesion.estado().toString().contains(marcaToken)
                && seguro.leer(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1")).equals(sesionPrevia.toString()), "Una actualización conserva la sesión y omite el selector");
        seguro.borrar(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1"));
        CopiaSinConexion imagenes = new CopiaSinConexion(aislado);
        String imagen = "/img/v/123456789?v=aaaaaaaa&t=md";
        File archivoImagen = imagenes.archivoImagen(imagen);
        comprobar(archivoImagen.getParentFile().mkdirs(), "Directorio cache aislado");
        Files.write(archivoImagen.toPath(), "LEGACY-SIN-ETAG".getBytes(StandardCharsets.UTF_8));
        comprobar(imagenes.imagenEnCache(imagen) == null, "No confiar en cache vieja sin ETag");
        byte[] png = android.util.Base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", android.util.Base64.DEFAULT);
        imagenes.guardarImagen(imagen, png, "\"bbbbbbbb-md\"");
        comprobar(imagenes.imagenEnCache(imagen) == null, "ETag distinto no se guarda bajo URL vieja");
        imagenes.guardarImagen(imagen, png, "\"aaaaaaaa-md\"");
        comprobar(imagenes.imagenEnCache(imagen) != null && "image/png".equals(CopiaSinConexion.mimeDe(archivoImagen)), "Cache privada con identidad fuerte");
        comprobar(imagenes.imagenEnCache("/img/v/123456789?v=bbbbbbbb&t=md") == null
                && imagenes.imagenEnCache("/img/v/987654321?v=aaaaaaaa&t=md") == null, "No cruzar ID/version");
        comprobar(!PoliticaCacheImagenes.almacenable(imagen, "\"aaaaaaaa-sm\"", "image/webp")
                && !PoliticaCacheImagenes.almacenable(imagen, "\"aaaaaaaa-md\"", "text/html"), "Variante y MIME correctos");
        ControlPrecargaImagenes presupuesto = new ControlPrecargaImagenes();
        comprobar(presupuesto.intentar("a", 0) && !presupuesto.intentar("a", 59999)
                && presupuesto.intentar("a", 60000) && presupuesto.intentar("a", 120000)
                && !presupuesto.intentar("a", 999999), "Tres intentos con pausa, sin bucle por304");
        JSONObject op = new JSONObject().put("op_id", "qa-pendiente-uno").put("tipo", "nota.crear")
                .put("datos", new JSONObject().put("texto", "Nota sintetica pendiente"));
        ColaOps cola = new ColaOps(aislado);
        comprobar(cola.agregar(new JSONArray().put(op).toString()) == 1, "Persistencia");
        File archivoCola = new File(archivos, "cola/ops.jsonl");
        byte[] hashCola = hash(archivoCola);
        ColaOps reabierta = new ColaOps(aislado);
        comprobar(reabierta.cantidad() == 1, "Reapertura tras cierre del proceso");
        comprobar(reabierta.agregar(new JSONArray().put(op).toString()) == 1 && reabierta.cantidad() == 1
                && java.util.Arrays.equals(hashCola, hash(archivoCola)), "Idempotencia de op_id");
        try {
            reabierta.agregar(new JSONArray().put(new JSONObject(op.toString()).put("tipo", "nota.borrar")).toString());
            throw new AssertionError("Se aceptó un identificador con otro contenido");
        } catch (org.json.JSONException esperado) {
            comprobar(java.util.Arrays.equals(hashCola, hash(archivoCola)), "La colisión conserva el archivo");
        }
        JSONObject grande = new JSONObject().put("op_id", "qa-demasiado-grande").put("tipo", "nota.crear")
                .put("datos", new JSONObject().put("texto", "á".repeat(40000)));
        comprobar(reabierta.agregar(new JSONArray().put(grande).toString()) == 0, "Tope por bytes UTF8");
        JSONObject local = new JSONObject().put("planes", new JSONArray()).put("avisos", new JSONArray())
                .put("notas", new JSONArray().put(new JSONObject().put("id", "confirmada-distinta").put("texto", "Nota sintetica confirmada")))
                .put("recordatorios", new JSONArray()).put("plantillas", new JSONArray()).put("preferencias", new JSONObject());
        File dirCopia = new File(archivos, "copia"); comprobar(dirCopia.mkdirs(), "Carpeta copia");
        File copia = new File(dirCopia, "snapshot.json.gz");
        try (FileOutputStream out = new FileOutputStream(copia); GZIPOutputStream gz = new GZIPOutputStream(out)) {
            gz.write(new JSONObject().put("version_esquema", 1).put("local", local).toString().getBytes(StandardCharsets.UTF_8));
            gz.finish(); out.getFD().sync();
        }
        Files.write(new File(dirCopia, "meta.json").toPath(), "{\"copia_at\":1}".getBytes(StandardCharsets.UTF_8));
        byte[] hashCopia = hash(copia);
        MigracionNube migracion = new MigracionNube(aislado);
        migracion.preparar(reabierta);
        comprobar(reabierta.cantidad() == 0, "Cola cloud separada");
        comprobar(java.util.Arrays.equals(hashCopia, hash(new File(archivos, "anterior_nube/snapshot.json.gz")))
                && java.util.Arrays.equals(hashCola, hash(new File(archivos, "anterior_nube/ops.jsonl")))
                && java.util.Arrays.equals(hashCopia, hash(copia)), "Archivo verificado y original conservado");
        JSONObject estado = migracion.estadoPublico();
        comprobar(estado.getBoolean("migration_pending") && estado.getJSONObject("migration_counts").getInt("notas") == 1
                && estado.getJSONObject("migration_counts").getInt("pendientes") == 1, "Snapshot raw separado de pendientes");
        migracion.decidir(false, null, reabierta);
        estado = migracion.estadoPublico();
        comprobar(!estado.getBoolean("migration_pending") && estado.getBoolean("migration_available")
                && new File(archivos, "anterior_nube/ops.jsonl").isFile(), "Defer conserva archivo y operaciones");
        File marca = new File(archivos, "anterior_nube/estado.json");
        JSONObject privada = new JSONObject(new String(Files.readAllBytes(marca.toPath()), StandardCharsets.UTF_8))
                .put("owner_uid", "qa-propietario-privado").put("tiktok_open_id", "qa-cuenta-privada");
        Files.write(marca.toPath(), privada.toString().getBytes(StandardCharsets.UTF_8));
        // El transporte HTTPS de pruebas NO abre sockets. El APK QA ni siquiera tiene permiso INTERNET.
        PruebaCodigoNube codigoNube = new PruebaCodigoNube();
        HttpsSintetica.cuerpo = png;
        java.net.URL.setURLStreamHandlerFactory(protocolo -> "https".equals(protocolo) ? new java.net.URLStreamHandler() {
            @Override protected java.net.URLConnection openConnection(java.net.URL u) { return new HttpsSintetica(u, codigoNube); }
        } : null);
        seguro.guardar("corte.nube.propietario.v1", "qa-original");
        codigoNube.probar(aislado);
        JSONObject otorgada = new JSONObject().put("estado", "autorizado").put("token", marcaToken).put("device_id", "qa-google")
                .put("expires_at", System.currentTimeMillis() / 1000L + 600);
        HttpsSintetica.tipo = "application/json";
        for (String uid : new String[] {"qa-ajeno", "qa-original"}) {
            otorgada.put("owner", new JSONObject().put("uid", uid));
            HttpsSintetica.cuerpo = otorgada.toString().getBytes(StandardCharsets.UTF_8);
            acceso.intercambiarGoogle(acceso.comenzarGoogle(), "prueba-firebase-sintetica");
            comprobar(acceso.autenticado() == uid.equals("qa-original") && !acceso.estado().toString().contains(marcaToken),
                    "Sólo la cuenta original puede completar la conexión sin mezclar la copia");
        }
        comprobar(HttpsSintetica.canjes == 2 && HttpsSintetica.ultimaUrl.endsWith("/api/native/auth/google"),
                "Cada selección intercambia una sola identidad sin navegador");
        seguro.borrar("corte.nube.propietario.v1");
        HttpsSintetica.cuerpo = png;
        HttpsSintetica.tipo = "image/png";
        seguro.guardar(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1"), new JSONObject().put("token", "corte_native_v1_" + "z".repeat(43))
                .put("expires_at", System.currentTimeMillis() / 1000L + 600).put("device_id", "qa-sintetico")
                .put("owner_uid", "qa-sintetico").put("cache_scope", "a".repeat(64)).toString());
        Nucleo nucleo = Nucleo.de(aislado);
        probarAcuses(archivos, nucleo, op);
        HttpsSintetica.tipo = "image/png";
        HttpsSintetica.cuerpo = png;
        comprobar(nucleo.estadoNativo().getBoolean("authenticated"), "Cuenta de prueba verificada para su copia");
        nucleo.cliente.pedir(new ClienteHub.Peticion("GET", "/img/v/333333333?v=aaaaaaaa&t=md"));
        ProxyHub proxy = new ProxyHub(nucleo);
        String pedido = "/img/v/333333333?v=aaaaaaaa&t=md";
        HttpsSintetica.etag = "\"bbbbbbbb-md\"";
        android.webkit.WebResourceResponse respuesta = ProxyHubQa.leer(proxy, pedido);
        comprobar(respuesta.getStatusCode() == 200 && nucleo.copia.imagenEnCache(pedido) == null
                && respuesta.getResponseHeaders().get("Cache-Control").contains("no-store"), "Proxy nativo rechaza persistir ETag distinto");
        HttpsSintetica.etag = "\"aaaaaaaa-md\"";
        ProxyHubQa.leer(proxy, pedido);
        comprobar(nucleo.copia.imagenEnCache(pedido) != null, "Proxy nativo persiste sólo imagen verificada");
        String md = "/img/v/444444444?v=aaaaaaaa&t=md", sm = "/img/v/444444444?v=aaaaaaaa&t=sm";
        nucleo.copia.guardarImagen(sm, png, "\"aaaaaaaa-sm\"");
        for (int status : new int[] { 404, 429, 503 }) {
            HttpsSintetica.codigo = status;
            respuesta = ProxyHubQa.leer(proxy, md);
            comprobar(respuesta.getStatusCode() == 200 && java.util.Arrays.equals(png, respuesta.getData().readAllBytes())
                    && respuesta.getResponseHeaders().get("Cache-Control").contains("no-store"), "Proxy nativo usa SM ante MD" + status);
        }
        respuesta = ProxyHubQa.leer(proxy, "/img/v/444444444?v=bbbbbbbb&t=md");
        comprobar(respuesta.getStatusCode() == 503, "Proxy nativo no mezcla versiones");
        probarProductos(nucleo, proxy, png);
        HttpsSintetica.codigo = 401;
        respuesta = ProxyHubQa.leer(proxy, md);
        comprobar(respuesta.getStatusCode() == 401, "Proxy nativo no oculta sesión vencida con imagen cacheada");
        seguro.borrar(SeguridadNube.claveDelOrigen("corte.nube.dispositivo.v1"));
        String dto = nucleo.estadoNativo().toString();
        comprobar(!dto.contains("\"token\"") && !dto.contains("code_verifier") && !dto.contains("tiktok_open_id")
                && !dto.contains("owner_uid") && new JSONObject(dto).getBoolean("native_client"), "DTO limpio");
    }

    private static void probarProductos(Nucleo nucleo, ProxyHub proxy, byte[] png) throws Exception {
        String pid = "1729000000000000001";
        String galeria = "/img/g/" + pid + "-11?v=cccccccc&t=md";
        JSONObject sku = new JSONObject().put("sku_id", "1729000000000000101").put("variante", "Azul / M")
                .put("propiedades", new JSONArray().put(new JSONObject().put("nombre", "Color").put("valor", "Azul")));
        JSONObject extendido = new JSONObject().put("galeria", new JSONArray().put(galeria))
                .put("muestra", new JSONObject().put("skus", new JSONArray().put(sku)));
        byte[] ficha = new JSONObject().put("product_id", pid).put("extendido", extendido)
                .put("muestras", new JSONArray()).toString().getBytes(StandardCharsets.UTF_8);
        HttpsSintetica.codigo = 200;
        HttpsSintetica.tipo = "application/json; charset=utf-8";
        HttpsSintetica.cuerpo = ficha;
        String ruta = "/api/productos/" + pid + "?desde=2026-11-01&q=Azul%20%2F%20M";
        android.webkit.WebResourceResponse r = ProxyHubQa.leer(proxy, ruta);
        comprobar(r.getStatusCode() == 200 && java.util.Arrays.equals(ficha, r.getData().readAllBytes()),
                "Ficha completa, propiedades de color y galeria llegan sin recorte nativo");
        comprobar((SeguridadNube.ORIGEN + ruta).equals(HttpsSintetica.ultimaUrl), "Query codificada llega intacta a HTTPS");
        HttpsSintetica.tipo = "image/png";
        HttpsSintetica.etag = "\"cccccccc-md\"";
        HttpsSintetica.cuerpo = png;
        r = ProxyHubQa.leer(proxy, galeria);
        comprobar(r.getStatusCode() == 200 && java.util.Arrays.equals(png, r.getData().readAllBytes())
                && nucleo.copia.imagenEnCache(galeria) != null, "Foto12 de galeria permitida y guardada con su identidad");
        comprobar(nucleo.copia.imagenEnCache(galeria.replace("-11?", "-10?")) == null,
                "Fotos de galeria no comparten clave de cache");
        byte[] snapshot = new JSONObject().put("version_esquema", 1).put("data_version", 3).put("local_rev", 4)
                .put("img_rev", 7).put("generado_at", 123).put("local", new JSONObject())
                .put("productos", new JSONArray().put(new JSONObject().put("product_id", pid)))
                .put("muestras", new JSONArray().put(new JSONObject().put("application_id", "5770000000000000001")
                        .put("variante", "Azul / M").put("sku_id", sku.getString("sku_id"))))
                .put("imagenes", new JSONArray().put(galeria)).toString().getBytes(StandardCharsets.UTF_8);
        HttpsSintetica.tipo = "application/json";
        HttpsSintetica.etag = "W/\"dv3-lr4-ir7-f1\"";
        HttpsSintetica.cuerpo = snapshot;
        nucleo.copia.actualizar(nucleo.cliente);
        try (java.io.InputStream in = nucleo.copia.abrirDescomprimida()) {
            comprobar(java.util.Arrays.equals(snapshot, in.readAllBytes()), "Copia nativa conserva todo el JSON de servidor");
        }
        comprobar(nucleo.copia.meta().imagenes.contains(galeria), "Precarga admite fotos g de galeria del snapshot");
        comprobar(nucleo.copia.meta().imgRev == 7 && HttpsSintetica.etag.equals(nucleo.copia.meta().etag),
                "Snapshot f1 conserva img_rev del cuerpo y ETag literal");
        HttpsSintetica.codigo = 304;
        comprobar(nucleo.copia.actualizar(nucleo.cliente) == null
                && HttpsSintetica.etag.equals(HttpsSintetica.ultimoIfNoneMatch)
                && nucleo.copia.meta().imgRev == 7, "Snapshot f1 reenvia ETag y acepta304 sin perder copia");
        HttpsSintetica.codigo = 200;
        HttpsSintetica.tipo = "image/png";
        HttpsSintetica.etag = "\"aaaaaaaa-md\"";
        HttpsSintetica.cuerpo = png;
    }

    private static byte[] hash(File f) throws Exception { return MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(f.toPath())); }
    private static void comprobar(boolean valor, String mensaje) { if (!valor) throw new AssertionError(mensaje); }

    private static void probarAcuses(File archivos, Nucleo nucleo, JSONObject op) throws Exception {
        File base = new File(archivos, "acuses");
        String scope = "a".repeat(64);
        ColaOps diario = new ColaOps(base, scope);
        diario.agregar(new JSONArray().put(op).toString());
        HttpsSintetica.tipo = "application/json";
        JSONObject valido = new JSONObject().put("op_id", op.getString("op_id")).put("estado", "duplicada");
        for (JSONArray lote : new JSONArray[] {
                new JSONArray().put(new JSONObject().put("op_id", "otra").put("estado", "aplicada")),
                new JSONArray().put(new JSONObject().put("op_id", op.getString("op_id")).put("estado", "pendiente")),
                new JSONArray().put(valido).put(valido) }) {
            HttpsSintetica.cuerpo = new JSONObject().put("resultados", lote).toString().getBytes(StandardCharsets.UTF_8);
            try { diario.enviar(nucleo.cliente); throw new AssertionError("Acuse inválido aceptado"); }
            catch (java.io.IOException esperado) { comprobar(new ColaOps(base, scope).cantidad() == 1, "Acuse inválido sobrevive reinicio"); }
        }
        HttpsSintetica.cuerpo = new JSONObject().put("resultados", new JSONArray().put(valido)).toString().getBytes(StandardCharsets.UTF_8);
        comprobar(diario.enviar(nucleo.cliente).getJSONArray("resultados").length() == 1 && new ColaOps(base, scope).cantidad() == 0,
                "Reintento con el mismo identificador confirma una sola operación");
    }

    private static final class HttpsSintetica extends javax.net.ssl.HttpsURLConnection {
        static int codigo = 200;
        static String etag = "\"aaaaaaaa-md\"";
        static String tipo = "image/png", ultimaUrl, ultimoIfNoneMatch;
        static byte[] cuerpo;
        static int canjes;
        final java.io.ByteArrayOutputStream pedido = new java.io.ByteArrayOutputStream();
        final PruebaCodigoNube pruebaCodigo;
        HttpsSintetica(java.net.URL u, PruebaCodigoNube pruebaCodigo) { super(u); this.pruebaCodigo = pruebaCodigo; }
        @Override public java.io.OutputStream getOutputStream() { return pedido; }
        @Override public int getResponseCode() throws java.io.IOException {
            ultimaUrl = url.toString();
            ultimoIfNoneMatch = getRequestProperty("If-None-Match");
            if (!SeguridadNube.HOST.equals(url.getHost()) || !"1".equals(getRequestProperty("X-CH-Hub"))
                    || !SeguridadNube.ORIGEN.equals(getRequestProperty("Origin"))
                    ) throw new java.io.IOException("Transporte de prueba inesperado");
            if (url.getPath().equals("/api/native/auth/start") || url.getPath().equals("/api/native/auth/poll")) {
                if (!"POST".equals(getRequestMethod()) || getRequestProperty("Authorization") != null || getRequestProperty("Cookie") != null)
                    throw new java.io.IOException("El intercambio por código debe ser un POST sin credenciales");
                cuerpo = pruebaCodigo.respuesta(url.getPath(), pedido.toString("UTF-8"));
                tipo = "application/json";
                return 200;
            }
            if (url.getPath().equals("/api/native/auth/google")) {
                if (!"POST".equals(getRequestMethod()) || getRequestProperty("Authorization") != null
                        || !pedido.toString("UTF-8").contains("prueba-firebase-sintetica")) throw new java.io.IOException("Canje inesperado");
                canjes++;
            } else if (!String.valueOf(getRequestProperty("Authorization")).startsWith("Bearer corte_native_v1_")) {
                throw new java.io.IOException("Falta sesión CUTGC en HTTPS sintético");
            }
            return codigo;
        }
        @Override public String getContentType() { return tipo; }
        @Override public java.util.Map<String, java.util.List<String>> getHeaderFields() {
            return java.util.Map.of("Content-Type", java.util.List.of(tipo), "Cache-Control", java.util.List.of("private, no-store"), "ETag", java.util.List.of(etag));
        }
        @Override public java.io.InputStream getInputStream() { return new java.io.ByteArrayInputStream(cuerpo); }
        @Override public java.io.InputStream getErrorStream() { return new java.io.ByteArrayInputStream("{}".getBytes(StandardCharsets.UTF_8)); }
        @Override public void disconnect() { }
        @Override public boolean usingProxy() { return false; }
        @Override public void connect() { }
        @Override public String getCipherSuite() { return "QA-sin-red"; }
        @Override public java.security.cert.Certificate[] getLocalCertificates() { return new java.security.cert.Certificate[0]; }
        @Override public java.security.cert.Certificate[] getServerCertificates() { return new java.security.cert.Certificate[0]; }
    }
}
