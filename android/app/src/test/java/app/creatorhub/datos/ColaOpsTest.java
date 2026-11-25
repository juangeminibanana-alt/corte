package app.creatorhub.datos;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public final class ColaOpsTest {
    @Rule public final TemporaryFolder carpeta = new TemporaryFolder();

    private static JSONObject nota(String id, String texto) throws JSONException {
        return new JSONObject().put("op_id", id).put("tipo", "nota.crear")
                .put("datos", new JSONObject().put("texto", texto));
    }

    private static JSONObject acuse(String id, String estado) throws JSONException {
        return new JSONObject().put("op_id", id).put("estado", estado);
    }

    @Test public void dosPulsacionesConcurrentesDejanUnaSolaLineaTrasReabrir() throws Exception {
        File base = carpeta.getRoot();
        ColaOps cola = new ColaOps(base, null);
        String entrada = new JSONArray().put(nota("n1", "Diseño")).toString();
        CountDownLatch inicio = new CountDownLatch(1);
        ExecutorService trabajadores = Executors.newFixedThreadPool(2);
        try {
            java.util.concurrent.Callable<Integer> guardar = () -> {
                inicio.await();
                return cola.agregar(entrada);
            };
            Future<Integer> a = trabajadores.submit(guardar);
            Future<Integer> b = trabajadores.submit(guardar);
            inicio.countDown();
            assertEquals(1, a.get(10, TimeUnit.SECONDS).intValue());
            assertEquals(1, b.get(10, TimeUnit.SECONDS).intValue());
        } finally {
            trabajadores.shutdownNow();
        }
        assertEquals(1, Files.readAllLines(base.toPath().resolve("cola/ops.jsonl")).size());
        assertEquals("n1", new ColaOps(base, null).pendientes().getJSONObject(0).getString("op_id"));
    }

    @Test public void colisionAlFinalDelLoteConservaElArchivoYLaMemoria() throws Exception {
        File base = carpeta.getRoot();
        ColaOps cola = new ColaOps(base, null);
        cola.agregar(new JSONArray().put(nota("n1", "Original")).toString());
        Path diario = base.toPath().resolve("cola/ops.jsonl");
        byte[] antes = Files.readAllBytes(diario);
        String lote = new JSONArray().put(nota("n2", "Nuevo")).put(nota("n1", "Distinto")).toString();
        assertThrows(JSONException.class, () -> cola.agregar(lote));
        assertArrayEquals(antes, Files.readAllBytes(diario));
        assertEquals(1, cola.cantidad());
        assertEquals(1, new ColaOps(base, null).cantidad());
    }

    @Test public void lineaTruncadaNoAbsorbeLaSiguienteNota() throws Exception {
        File base = carpeta.getRoot();
        ColaOps original = new ColaOps(base, null);
        original.agregar(new JSONArray().put(nota("n1", "Anterior")).toString());
        Path diario = base.toPath().resolve("cola/ops.jsonl");
        Files.write(diario, "{\"op_id\":".getBytes(StandardCharsets.UTF_8), StandardOpenOption.APPEND);
        ColaOps reabierta = new ColaOps(base, null);
        reabierta.agregar(new JSONArray().put(nota("n2", "Posterior")).toString());
        JSONArray pendientes = new ColaOps(base, null).pendientes();
        assertEquals(2, pendientes.length());
        assertEquals("n1", pendientes.getJSONObject(0).getString("op_id"));
        assertEquals("n2", pendientes.getJSONObject(1).getString("op_id"));
    }

    @Test public void acuseParcialSoloConfirmaOperacionesDelLote() throws Exception {
        List<String> ids = List.of("n1", "n2");
        assertEquals(Set.of("n1"), ColaOps.validarAcuse(ids,
                new JSONArray().put(acuse("n1", "duplicada"))));
        assertTrue(ColaOps.validarAcuse(ids, new JSONArray()).isEmpty());
    }

    @Test public void acuseIncompletoAjenoRepetidoODesconocidoSeRechaza() throws Exception {
        List<String> ids = List.of("n1", "n2");
        assertThrows(IOException.class, () -> ColaOps.validarAcuse(ids, null));
        assertThrows(IOException.class, () -> ColaOps.validarAcuse(ids,
                new JSONArray().put(acuse("n3", "aplicada"))));
        assertThrows(IOException.class, () -> ColaOps.validarAcuse(ids,
                new JSONArray().put(acuse("n1", "aplicada")).put(acuse("n1", "duplicada"))));
        assertThrows(IOException.class, () -> ColaOps.validarAcuse(ids,
                new JSONArray().put(acuse("n1", "desconocido"))));
    }
}
