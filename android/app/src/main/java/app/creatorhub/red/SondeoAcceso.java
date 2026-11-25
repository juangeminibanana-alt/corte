package app.creatorhub.red;

import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

/** Sondea en un trabajador de un solo hilo y descarta la continuación de un ciclo de vida anterior. */
public final class SondeoAcceso {
    private final ScheduledExecutorService reloj;
    private final BooleanSupplier consultar;
    private final LongSupplier demora;
    private ScheduledFuture<?> siguiente;
    private volatile long version;

    public SondeoAcceso(ScheduledExecutorService reloj, BooleanSupplier consultar, LongSupplier demora) {
        this.reloj = reloj;
        this.consultar = consultar;
        this.demora = demora;
    }

    public synchronized void actualizar(boolean activo) {
        long nueva = ++version;
        if (siguiente != null) siguiente.cancel(false);
        siguiente = null;
        if (activo) programar(nueva, 0);
    }

    private synchronized void programar(long ciclo, long espera) {
        if (ciclo != version) return;
        siguiente = reloj.schedule(() -> {
            if (ciclo == version && consultar.getAsBoolean()) {
                programar(ciclo, Math.max(250L, demora.getAsLong()));
            }
        }, espera, TimeUnit.MILLISECONDS);
    }
}
