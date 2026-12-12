package org.polyflow.student;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.URLConnection;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    interface Reply { void send(String value, String error); }
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private WebView workspace;
    private School school;
    private DeepSeek ai;
    private Materials materials;
    private Pairing pairing;
    private Reply scanReply;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        WebView.setWebContentsDebuggingEnabled(false);
        FrameLayout root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        root.setBackgroundColor(0xfff5f7fb);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        getWindow().setStatusBarColor(0xfff5f7fb);
        getWindow().setNavigationBarColor(0xfff5f7fb);
        setContentView(root);
        workspace = new WebView(this);
        root.addView(workspace, -1, -1);
        school = new School(this, root);
        materials = new Materials(this, school);
        ai = new DeepSeek(this);
        configure(workspace);
        workspace.setWebChromeClient(new android.webkit.WebChromeClient());
        workspace.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // The game stays in its bundled child frame. No remote or top-level navigation.
                return request.isForMainFrame() || !"GET".equals(request.getMethod()) ||
                    !"https://polyflow.invalid/campus-game/index.html".equals(request.getUrl().toString());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri address = request.getUrl();
                String path = address.getPath();
                if (!"GET".equals(request.getMethod()) || !"https".equals(address.getScheme()) ||
                    !"polyflow.invalid".equals(address.getEncodedAuthority()) || path == null ||
                    !path.matches("/[A-Za-z0-9./_-]+") || path.contains("..") ||
                    (request.isForMainFrame() && !path.equals("/index.html"))) return deny();
                try {
                    InputStream source = getAssets().open(path.substring(1));
                    String type = URLConnection.guessContentTypeFromName(path);
                    if (path.endsWith(".js") || path.endsWith(".mjs")) type = "text/javascript";
                    if (path.endsWith(".wasm")) type = "application/wasm";
                    if (path.endsWith(".css")) type = "text/css";
                    if (path.endsWith(".svg")) type = "image/svg+xml";
                    if (path.endsWith(".webp")) type = "image/webp";
                    if (path.endsWith(".json")) type = "application/json";
                    if (path.endsWith(".woff2")) type = "font/woff2";
                    if (path.endsWith(".glb")) type = "model/gltf-binary";
                    if (type == null) type = "application/octet-stream";
                    return new WebResourceResponse(type, "UTF-8", 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"), source);
                } catch (Exception e) { return deny(); }
            }
            @Override public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript("!!(HTMLScriptElement.supports && HTMLScriptElement.supports('importmap'))", value -> {
                    if (!"true".equals(value) && !isFinishing()) new AlertDialog.Builder(MainActivity.this)
                        .setMessage("请更新 Android System WebView 或 Chrome 后重试。\nUpdate Android System WebView or Chrome.")
                        .setPositiveButton(android.R.string.ok, null).show();
                });
            }
        });
        workspace.addJavascriptInterface(new Bridge(), "PolyFlowAndroid");
        workspace.loadUrl("https://polyflow.invalid/index.html");
    }

    static void configure(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setGeolocationEnabled(false);
    }

    static WebResourceResponse deny() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private final class Bridge {
        @JavascriptInterface public void postMessage(String message) {
            try {
                JSONObject request = new JSONObject(message);
                int id = request.getInt("id");
                String op = request.getString("op");
                String data = request.optString("data", "");
                Reply reply = (value, error) -> runOnUiThread(() -> {
                    if (!isDestroyed()) workspace.evaluateJavascript("window.polyflowReply(" + id + ","
                        + JSONObject.quote(value) + "," + JSONObject.quote(error) + ")", null);
                });
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    try { dispatch(op, data, reply); }
                    catch (Exception e) { reply.send("", "UNSUPPORTED"); }
                });
            } catch (Exception ignored) { /* Only well-formed local requests. */ }
        }
    }

    private void dispatch(String op, String data, Reply reply) throws Exception {
        Pairing current = pairing;
        switch (op) {
            case "scan":
                if (scanReply != null) { reply.send("", "CANCELLED"); return; }
                forgetPairKeys();
                pairing = null;
                scanReply = reply;
                if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[] {Manifest.permission.CAMERA}, 1);
                } else scan();
                break;
            case "loginKey":
            case "aiImportKey":
                if (current == null) { reply.send("", "LINK_CLOSED"); return; }
                issueKey(current, op.equals("aiImportKey"), reply);
                break;
            case "aiImport":
                if (current == null || current.aiKey == null) { reply.send("", "LINK_CLOSED"); return; }
                Pairing.TransferKey transfer = current.aiKey;
                current.aiKey = null;
                ai.importKey(transfer, data, reply);
                break;
            case "forgetPairKeys":
                forgetPairKeys();
                reply.send("", "");
                break;
            case "exchange":
                if (current == null) { reply.send("", "LINK_CLOSED"); return; }
                network.execute(() -> {
                    try {
                        String value = current.exchange(data);
                        runOnUiThread(() -> {
                            if (current == pairing) reply.send(value, "");
                            else reply.send("", "LINK_CLOSED");
                        });
                    } catch (Exception e) { reply.send("", "NETWORK"); }
                });
                break;
            case "login":
                materials.clear();
                JSONObject account = null;
                if (!data.isEmpty()) {
                    if (current == null) { reply.send("", "LINK_CLOSED"); return; }
                    account = current.consume(data);
                } else if (current != null) current.loginKey = null;
                school.login(account, reply);
                break;
            case "canvas":
                school.read(data, reply);
                break;
            case "material": materials.fetch(data, reply); break;
            case "materialMore": materials.more(data, reply); break;
            case "materialSave": materials.save(data, reply); break;
            case "aiStatus": ai.status(reply); break;
            case "aiSetup": ai.setup(reply); break;
            case "aiClear": ai.clear(reply); break;
            case "ai": ai.complete(data, reply); break;
            case "open":
                if (data.startsWith("https://outlook.office.com/mail/")) {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(data)));
                    reply.send("", "");
                } else school.open(data, reply);
                break;
            case "logout":
                materials.clear();
                forgetPairKeys();
                school.logout(reply);
                break;
            default:
                reply.send("", "UNSUPPORTED");
        }
    }

    private void issueKey(Pairing current, boolean forAI, Reply reply) {
        Pairing.TransferKey key = new Pairing.TransferKey();
        if (forAI) {
            ai.cancelImport();
            current.aiKey = key;
        } else current.loginKey = key;
        network.execute(() -> {
            try {
                String publicKey = key.generate();
                runOnUiThread(() -> {
                    if (current != pairing || (forAI ? current.aiKey : current.loginKey) != key) {
                        reply.send("", "LINK_CLOSED");
                    } else reply.send(publicKey, "");
                });
            } catch (Exception e) { reply.send("", "UNSUPPORTED"); }
        });
    }

    private void forgetPairKeys() {
        ai.cancelImport();
        school.forget();
        if (pairing != null) {
            pairing.loginKey = null;
            pairing.aiKey = null;
        }
    }

    private void scan() { startActivityForResult(new Intent(this, ScanActivity.class), 1); }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code != 1 || scanReply == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) scan();
        else {
            scanReply.send("", "PERMISSION");
            scanReply = null;
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent intent) {
        if (code == Materials.SAVE) { materials.saved(result, intent); return; }
        if (code != 1 || scanReply == null) return;
        Reply reply = scanReply;
        scanReply = null;
        if (result != RESULT_OK || intent == null) {
            reply.send("", result == RESULT_CANCELED ? "CANCELLED" : "PERMISSION");
            return;
        }
        String scanned = intent.getStringExtra("code");
        try { pairing = new Pairing(scanned); reply.send(scanned, ""); }
        catch (Exception e) { reply.send("", "UNSUPPORTED"); }
    }

    @Override public void onBackPressed() {
        if (school.close()) return;
        workspace.evaluateJavascript("(() => { const d = document.querySelector('dialog.campus-game[open]'); " +
            "if (!d) return false; d.close(); return true; })()", handled -> {
            if ("true".equals(handled) || isFinishing() || isDestroyed()) return;
            if (workspace.canGoBack()) workspace.goBack();
            else super.onBackPressed();
        });
    }

    @Override protected void onDestroy() {
        forgetPairKeys();
        ai.destroy();
        materials.destroy();
        network.shutdownNow();
        pairing = null;
        school.destroy();
        workspace.destroy();
        super.onDestroy();
    }
}
