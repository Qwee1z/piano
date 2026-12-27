package app.piano.tablet;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/** Оболочка: показывает приложение из файлов внутри APK и даёт ему доступ к пианино и файлам. */
public final class MainActivity extends Activity {
    // Адрес зарезервирован Google для локальных страниц, в сеть он не ведёт.
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK = 1, SAVE = 2, MIN_WEBVIEW = 114;
    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html"); MIME.put("js", "text/javascript"); MIME.put("css", "text/css");
        MIME.put("json", "application/json"); MIME.put("png", "image/png"); MIME.put("svg", "image/svg+xml");
        MIME.put("mp3", "audio/mpeg"); MIME.put("woff2", "font/woff2"); MIME.put("woff", "font/woff"); MIME.put("wasm", "application/wasm");
    }

    private WebView web;
    private PianoMidi midi;
    private ValueCallback<Uri[]> picking;
    private File saveFile;
    private OutputStream saveOut;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        // Во время занятия трогают пианино, а не экран: он не должен гаснуть.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(16, 17, 20));
        setContentView(root);
        boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        try {
            web = new WebView(this);
        } catch (RuntimeException e) { // WebView отключён или как раз обновляется
            tooOld(); return;
        }
        PackageInfo pi = WebView.getCurrentWebViewPackage();
        if (pi != null && major(pi.versionName) < MIN_WEBVIEW) { tooOld(); return; }
        WebView.setWebContentsDebuggingEnabled(debug);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        // Вырез камеры и экранная клавиатура не должны закрывать страницу.
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        web.setBackgroundColor(Color.rgb(16, 17, 20));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chooser());
        midi = new PianoMidi(this, this::js, debug);
        web.addJavascriptInterface(new Bridge(), "Android");
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        web.loadUrl("https://" + HOST + "/index.html");
    }

    private static int major(String v) {
        try { return Integer.parseInt(v.split("\\.")[0]); } catch (RuntimeException e) { return MIN_WEBVIEW; }
    }
    private void tooOld() {
        new AlertDialog.Builder(this).setTitle("Нужно обновление")
            .setMessage("Обновите «Android System WebView» и Chrome в магазине приложений, затем откройте Piano снова.")
            .setPositiveButton("Закрыть", (d, w) -> finish()).setCancelable(false).show();
    }
    private void js(String code) { runOnUiThread(() -> { if (web != null) web.evaluateJavascript(code, null); }); }

    @Override public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) hideBars();
    }
    @SuppressWarnings("deprecation")
    private void hideBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            c.hide(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override protected void onStop() { super.onStop(); js("window.__shown&&__shown(false)"); }
    @Override protected void onStart() { super.onStart(); js("window.__shown&&__shown(true)"); }
    @Override protected void onDestroy() {
        if (midi != null) midi.close();
        if (web != null) { WebView w = web; web = null; ((FrameLayout) w.getParent()).removeView(w); w.destroy(); }
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { back(); } // до Android 13; дальше работает обработчик из onCreate
    private void back() {
        if (web == null) { finish(); return; }
        web.evaluateJavascript("!!(window.__back&&__back())", r -> { if (!"true".equals(r)) moveTaskToBack(true); });
    }

    // ---------- страницы из APK ----------
    private final class Pages extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!"https".equals(u.getScheme()) && !"http".equals(u.getScheme())) return null; // blob: и data: браузер читает сам
            String path = u.getPath();
            if (HOST.equals(u.getHost()) && path != null && !path.contains("..")) try {
                InputStream in = getAssets().open("www" + ("/".equals(path) ? "/index.html" : path));
                String type = MIME.get(path.substring(path.lastIndexOf('.') + 1));
                if (type == null) type = "application/octet-stream";
                Map<String, String> h = new HashMap<>();
                h.put("Cache-Control", "no-cache");
                return new WebResourceResponse(type, type.startsWith("text/") || type.endsWith("json") ? "utf-8" : null, 200, "OK", h, in);
            } catch (IOException e) { /* файла нет: ниже ответим 404 */ }
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
        }
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return !HOST.equals(r.getUrl().getHost()); }
        /** Не хватило памяти при распознавании: перезапускаем экран вместо вылета всего приложения. */
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            Toast.makeText(MainActivity.this, "Планшету не хватило памяти, приложение перезапущено", Toast.LENGTH_LONG).show();
            recreate();
            return true;
        }
    }

    // ---------- выбор файлов ----------
    private final class Chooser extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (picking != null) picking.onReceiveValue(null);
            picking = cb;
            // Многие файловые менеджеры не знают типа .mxl и .mid, поэтому показываем все файлы, а формат проверит само приложение.
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try { startActivityForResult(i, PICK); } catch (ActivityNotFoundException e) { picking = null; return false; }
            return true;
        }
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == PICK && picking != null) {
            Uri[] out = null;
            if (result == RESULT_OK && data != null) {
                ClipData c = data.getClipData();
                if (c != null) { out = new Uri[c.getItemCount()]; for (int i = 0; i < out.length; i++) out[i] = c.getItemAt(i).getUri(); }
                else if (data.getData() != null) out = new Uri[]{data.getData()};
            }
            picking.onReceiveValue(out); picking = null;
        } else if (code == SAVE && saveFile != null) {
            final File f = saveFile; saveFile = null;
            final Uri to = result == RESULT_OK && data != null ? data.getData() : null;
            new Thread(() -> {
                String done = "null";
                if (to != null) try (InputStream in = new FileInputStream(f); OutputStream o = getContentResolver().openOutputStream(to, "wt")) {
                    byte[] b = new byte[1 << 16]; int n;
                    while ((n = in.read(b)) > 0) o.write(b, 0, n);
                    done = "true";
                } catch (IOException | RuntimeException e) { done = "false"; }
                f.delete(); // своя временная копия в кэше приложения
                js("window.__saved&&__saved(" + done + ")");
            }).start();
        }
    }

    /** Методы, которые вызывает страница. Имена совпадают с src/android.ts. */
    private final class Bridge {
        @JavascriptInterface public void midiStart() { runOnUiThread(() -> { if (midi != null) midi.start(); }); }
        @JavascriptInterface public void midiSend(String id, String hex, double delayMs) { midi.send(id, hex, delayMs); }
        @JavascriptInterface public void midiFlush(String id) { midi.flush(id); }

        @JavascriptInterface public synchronized boolean saveBegin() {
            try {
                if (saveOut != null) saveOut.close();
                saveFile = new File(getCacheDir(), "export.tmp");
                saveOut = new FileOutputStream(saveFile);
                return true;
            } catch (IOException e) { return false; }
        }
        @JavascriptInterface public synchronized boolean saveChunk(String b64) {
            try { saveOut.write(Base64.decode(b64, Base64.DEFAULT)); return true; } catch (IOException | RuntimeException e) { return false; }
        }
        @JavascriptInterface public synchronized boolean saveEnd(String name, String type) {
            try { saveOut.close(); saveOut = null; } catch (IOException | RuntimeException e) { return false; }
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name);
                try { startActivityForResult(i, SAVE); } catch (ActivityNotFoundException e) { js("window.__saved&&__saved(false)"); }
            });
            return true;
        }
    }
}
