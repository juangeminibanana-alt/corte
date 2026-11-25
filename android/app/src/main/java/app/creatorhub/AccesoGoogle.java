package app.creatorhub;

import android.app.Activity;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import app.creatorhub.red.CanalNube;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.auth.GoogleAuthProvider;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;

/** Selector del sistema. Tanto las pruebas de Google/Firebase como el canje de CUTGC permanecen en código nativo. */
final class AccesoGoogle {
    private static final String SIN_CONFIGURACION = "Esta compilación no tiene configurado el inicio con Google. "
            + "Quien prepara el APK debe registrar su paquete y su firma en Firebase y compilarlo con el cliente OAuth web del proyecto.";
    private static final String NO_DISPONIBLE = "El inicio con Google no está disponible en este dispositivo. Revisa Servicios de Google Play.";
    private static final String NO_CONFIRMADA = "No se pudo confirmar tu cuenta de Google. Vuelve a intentarlo.";
    // FirebaseAuth es compartida por el proceso. Un callback tardío no debe cerrar el login del siguiente intento.
    private static boolean firebaseOcupado;
    private final Activity actividad;
    private final Nucleo nucleo;
    private final CanalNube canal;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Executor callbacks = main::post;
    private Object actual;
    private CancellationSignal selector;
    private final Runnable tiempo = () -> terminar("Google tardó en responder. Vuelve a seleccionar tu cuenta.");

    AccesoGoogle(Activity actividad, Nucleo nucleo) {
        this.actividad = actividad;
        this.nucleo = nucleo;
        canal = nucleo.cliente.nube;
    }

    static String impedimentoDeAcceso(String clienteWeb, BooleanSupplier playDisponible) {
        if (clienteWeb == null || clienteWeb.trim().isEmpty()) return SIN_CONFIGURACION;
        return playDisponible.getAsBoolean() ? null : NO_DISPONIBLE;
    }

    void elegir(Object intento) {
        if (!canal.vigente(intento)) return;
        actual = intento;
        if (actividad.isFinishing() || actividad.isDestroyed()) { cerrar(); return; }
        if (firebaseOcupado) { terminar("Google está terminando la consulta anterior. Vuelve a intentarlo."); return; }
        try {
            String clientId = actividad.getString(R.string.default_web_client_id);
            String impedimento = impedimentoDeAcceso(clientId, () -> GoogleApiAvailabilityLight.getInstance()
                    .isGooglePlayServicesAvailable(actividad, 230815045) == ConnectionResult.SUCCESS);
            if (impedimento != null) {
                terminar(impedimento);
                return;
            }
            main.postDelayed(tiempo, 90_000);
            selector = new CancellationSignal();
            GetCredentialRequest pedido = new GetCredentialRequest.Builder()
                    .addCredentialOption(new GetSignInWithGoogleOption.Builder(clientId).build()).build();
            CredentialManager.create(actividad).getCredentialAsync(actividad, pedido, selector, callbacks,
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override public void onResult(GetCredentialResponse resultado) {
                            if (actual != intento) return;
                            selector = null;
                            try {
                                Credential credencial = resultado.getCredential();
                                if (!(credencial instanceof CustomCredential) || !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credencial.getType())) {
                                    terminar(NO_CONFIRMADA);
                                    return;
                                }
                                confirmar(intento, GoogleIdTokenCredential.createFrom(credencial.getData()).getIdToken());
                            // createFrom es Kotlin y puede lanzar una excepción de formato sin declararla a Java.
                            } catch (Exception e) { terminar(NO_CONFIRMADA); }
                        }
                        @Override public void onError(GetCredentialException error) {
                            if (actual != intento) return;
                            selector = null;
                            if (error instanceof GetCredentialCancellationException) terminar(null);
                            else if (error instanceof NoCredentialException) terminar("No se encontró una cuenta de Google en este dispositivo.");
                            else terminar(NO_DISPONIBLE);
                        }
                    });
        } catch (RuntimeException e) { terminar(NO_DISPONIBLE); }
    }

    private void confirmar(Object intento, String tokenGoogle) {
        FirebaseAuth auth = FirebaseAuth.getInstance();
        firebaseOcupado = true;
        try {
            auth.signInWithCredential(GoogleAuthProvider.getCredential(tokenGoogle, null))
                    .addOnCompleteListener(callbacks, login -> {
                        try {
                            FirebaseUser usuario = login.isSuccessful() && login.getResult() != null ? login.getResult().getUser() : null;
                            if (actual != intento || usuario == null) { recibir(auth, intento, null); return; }
                            usuario.getIdToken(false).addOnCompleteListener(callbacks, prueba ->
                                    recibir(auth, intento, prueba.isSuccessful() && prueba.getResult() != null ? prueba.getResult().getToken() : null));
                        } catch (RuntimeException e) { recibir(auth, intento, null); }
                    });
        } catch (RuntimeException e) { recibir(auth, intento, null); }
    }

    private void recibir(FirebaseAuth auth, Object intento, String prueba) {
        try { auth.signOut(); } catch (RuntimeException e) { prueba = null; }
        firebaseOcupado = false;
        if (actual != intento) return;
        if (prueba == null || prueba.isEmpty()) { terminar(NO_CONFIRMADA); return; }
        main.removeCallbacks(tiempo);
        actual = null;
        final String idToken = prueba;
        nucleo.io.execute(() -> { canal.intercambiarGoogle(intento, idToken); nucleo.despertar(); });
    }

    private void terminar(String mensaje) {
        Object intento = actual;
        actual = null;
        main.removeCallbacks(tiempo);
        if (selector != null) {
            selector.cancel();
            selector = null;
        }
        canal.terminarGoogle(intento, mensaje);
    }

    void cerrar() { if (actual != null) terminar(null); }
}
