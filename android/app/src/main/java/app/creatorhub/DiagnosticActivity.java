package app.creatorhub;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.ScrollView;
import app.creatorhub.sistema.BarrasSistema;

/** Independent recovery screen for devices where the app's renderer cannot start. */
public final class DiagnosticActivity extends Activity {
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        float density = getResources().getDisplayMetrics().density;
        int margin = Math.round(24 * density);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(margin, margin, margin, margin);
        panel.setBackgroundColor(getColor(R.color.cutgc_canvas));
        TextView title = new TextView(this);
        title.setText(R.string.diagnostico);
        title.setTextSize(26);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(getColor(R.color.cutgc_ink));
        panel.addView(title);
        PackageInfo provider = WebView.getCurrentWebViewPackage();
        String info = "CUTGC " + BuildConfig.VERSION_NAME + "\nAndroid " + Build.VERSION.RELEASE
                + "\nAndroid System WebView " + (provider == null ? "no disponible" : provider.versionName);
        TextView details = new TextView(this);
        details.setText(info);
        details.setTextIsSelectable(true);
        details.setTextColor(getColor(R.color.cutgc_ink));
        details.setPadding(0, margin, 0, margin);
        panel.addView(details);
        Button open = new Button(this);
        open.setText("Volver a abrir CUTGC");
        open.setOnClickListener(v -> {
            startActivity(new Intent(this, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK));
            finish();
        });
        panel.addView(open);
        Button copy = new Button(this);
        copy.setText("Copiar diagnóstico");
        copy.setOnClickListener(v -> {
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            if (clipboard != null) clipboard.setPrimaryClip(ClipData.newPlainText(getString(R.string.diagnostico), info));
        });
        panel.addView(copy);
        ScrollView pagina = new ScrollView(this);
        pagina.setBackgroundColor(getColor(R.color.cutgc_canvas));
        pagina.setFillViewport(true);
        pagina.setFitsSystemWindows(true);
        pagina.addView(panel);
        setContentView(pagina);
        BarrasSistema.sobreLienzoNativo(this);
    }
}
