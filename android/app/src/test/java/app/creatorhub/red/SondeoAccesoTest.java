package app.creatorhub.red;

import static org.junit.Assert.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public final class SondeoAccesoTest {
    @Test public void pausaReanudacionYRecreacionNoDuplicanConsultas() throws Exception {
        ScheduledExecutorService reloj = Executors.newSingleThreadScheduledExecutor();
        CountDownLatch enCurso = new CountDownLatch(1), terminar = new CountDownLatch(1);
        AtomicInteger veces = new AtomicInteger();
        SondeoAcceso control = new SondeoAcceso(reloj, () -> {
            if (veces.incrementAndGet() == 1) {
                enCurso.countDown();
                try { if (!terminar.await(3, TimeUnit.SECONDS)) throw new AssertionError("No se liberó el sondeo"); }
                catch (InterruptedException e) { throw new AssertionError(e); }
                return true;
            }
            return false;
        }, () -> 10000);
        try {
            control.actualizar(true);
            assertTrue(enCurso.await(3, TimeUnit.SECONDS));
            control.actualizar(false);
            control.actualizar(true);
            control.actualizar(false);
            terminar.countDown();
            reloj.submit(() -> {}).get(3, TimeUnit.SECONDS);
            assertEquals(1, veces.get());
            control.actualizar(true);
            reloj.submit(() -> {}).get(3, TimeUnit.SECONDS);
            assertEquals(2, veces.get());
        } finally {
            terminar.countDown();
            reloj.shutdownNow();
        }
    }
}
