package app.creatorhub.sistema;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import app.creatorhub.R;

/** Apariencia de la hora, los indicadores del sistema y los controles de navegación. */
public final class BarrasSistema {
    private BarrasSistema() { }

    @SuppressWarnings("deprecation")
    public static void sobreLienzoNativo(Activity actividad) {
        Window ventana = actividad.getWindow();
        int fondo = actividad.getColor(R.color.cutgc_canvas);
        if (Build.VERSION.SDK_INT < 35) {
            ventana.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            ventana.setStatusBarColor(fondo);
            ventana.setNavigationBarColor(fondo);
        }
        if (Build.VERSION.SDK_INT >= 29) {
            ventana.setStatusBarContrastEnforced(false);
            ventana.setNavigationBarContrastEnforced(false);
        }
        // Con edge-to-edge el lienzo de la vista se dibuja detrás de ambas barras.
        // A partir de esta luminancia, los iconos negros contrastan más que los blancos.
        aplicarIconos(actividad, Color.luminance(fondo) > 0.179f);
    }

    @SuppressWarnings("deprecation")
    public static void aplicarIconos(Activity actividad, boolean fondoClaro) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controlador = actividad.getWindow().getInsetsController();
            if (controlador == null) return;
            int banderas = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controlador.setSystemBarsAppearance(fondoClaro ? banderas : 0, banderas);
        } else {
            View decorado = actividad.getWindow().getDecorView();
            int banderas = decorado.getSystemUiVisibility();
            int luz = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decorado.setSystemUiVisibility(fondoClaro ? (banderas | luz) : (banderas & ~luz));
        }
    }
}
