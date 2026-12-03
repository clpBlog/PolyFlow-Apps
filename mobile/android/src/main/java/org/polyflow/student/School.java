package org.polyflow.student;

import android.app.AlertDialog;
import android.net.Uri;
import android.os.Handler;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Scanner;
import java.util.UUID;
import java.util.regex.Pattern;

import org.polyflow.student.MainActivity.Reply;

// The school owns its normal browser login. No JavaScript interface is added to either school view.
final class School {
    private static final String CANVAS = "https://canvas.polyu.edu.hk";
    private static final String ALIAS = "https://canvas-polyu.instructure.com";
    private static final String ADFS = "https://adfs.polyu.edu.hk";
    private static final String ID = "[1-9][0-9]{0,19}";
    private static final Pattern READ = Pattern.compile("/api/v1/(?:users/self|courses(?:/" + ID + "/"
        + "(?:assignments(?:/" + ID + "/submissions/self)?|modules(?:/" + ID + "/items(?:/" + ID
        + ")?)?|files/" + ID + "|assignment_groups))?)");
    private final MainActivity activity;
    private final FrameLayout root;
    private final String script;
    private final Handler handler = new Handler();
    private final List<Reply> waiting = new ArrayList<>();
    private WebView dashboard, visible;
    private LinearLayout panel;
    private TextView address;
    private AlertDialog prompt;
    private JSONObject staged;
    private long expires;
    private boolean verified, checking;

    School(MainActivity activity, FrameLayout root) {
        this.activity = activity;
        this.root = root;
        try (Scanner file = new Scanner(activity.getAssets().open("school.js"), "UTF-8")) {
            script = file.useDelimiter("\\A").next().trim();
        } catch (Exception e) { throw new IllegalStateException("Missing school assets"); }
    }

    private static String origin(String raw) {
        try {
            URI url = new URI(raw);
            String host = url.getHost();
            if (!"https".equals(url.getScheme()) || host == null || url.getRawUserInfo() != null ||
                (url.getPort() != -1 && url.getPort() != 443)) return "";
            if (host.endsWith(".polyu.edu.hk") || host.equals("canvas-polyu.instructure.com") ||
                host.equals("sso.canvaslms.com") || host.equals("login.microsoftonline.com") ||
                host.equals("login.microsoft.com") || host.equals("login.live.com")) return "https://" + host;
        } catch (Exception ignored) { }
        return "";
    }

    static boolean canvas(String url) {
        String site = origin(url);
        return CANVAS.equals(site) || ALIAS.equals(site);
    }

    private static boolean adfs(String url) {
        return ADFS.equals(origin(url)) && "/adfs/ls/".equals(Uri.parse(url).getEncodedPath());
    }

    void login(JSONObject account, Reply reply) {
        if (visible != null) { reply.send("", "CANCELLED"); return; }
        destroy();
        staged = account;
        expires = SystemClock.elapsedRealtime() + 120000;
        begin(reply, true);
    }

    private void begin(Reply reply, boolean manual) {
        waiting.add(reply);
        if (dashboard != null) return;
        WebView page = createPage();
        dashboard = page;
        if (manual) show(page);
        if (staged != null) handler.postDelayed(() -> {
            if (dashboard == page) forget();
        }, 120000);
        handler.postDelayed(() -> {
            if (dashboard == page && !verified) finish("", manual ? "NETWORK" : "LOGIN_REQUIRED");
        }, manual ? 300000 : 25000);
        page.loadUrl(CANVAS + "/");
    }

    private static boolean allowedRead(String path) {
        if (path.length() > 4096 || path.contains("#") || path.contains("\\")) return false;
        String route = path.split("\\?", 2)[0];
        if (READ.matcher(route).matches()) return true;
        if (!route.matches("/api/v1/courses/" + ID + "/pages/[^/]+")) return false;
        String slug = Uri.decode(route.substring(route.lastIndexOf('/') + 1));
        return !slug.equals(".") && !slug.equals("..") && slug.matches("[^/\\\\%?#\\p{Cntrl}]+");
    }

    String canvasSite() {
        return verified && canvas(dashboard.getUrl()) ? origin(dashboard.getUrl()) : "";
    }

    void file(String path, Materials.Chunks chunks, Reply reply) {
        if (canvasSite().isEmpty()) { reply.send("", "LOGIN_REQUIRED"); return; }
        message(dashboard, path, chunks, reply);
    }

    void read(String path, Reply reply) {
        if (!allowedRead(path)) { reply.send("", "DENIED"); return; }
        if (!verified) {
            begin((id, error) -> {
                if (error.isEmpty()) read(path, reply);
                else reply.send("", error);
            }, false);
            return;
        }
        if (!canvas(dashboard.getUrl())) { reply.send("", "LOGIN_REQUIRED"); return; }
        message(dashboard, path, reply);
    }

    void open(String url, Reply reply) {
        if (!canvas(url)) { reply.send("", "DENIED"); return; }
        if (visible != null) { reply.send("", "CANCELLED"); return; }
        WebView page = createPage();
        show(page);
        page.loadUrl(url);
        reply.send("", "");
    }

    private WebView createPage() {
        WebView page = new WebView(activity);
        MainActivity.configure(page);
        page.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                if (!req.isForMainFrame()) return !"https".equals(req.getUrl().getScheme());
                if (!origin(req.getUrl().toString()).isEmpty()) return false;
                fail(view, "DENIED");
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                if (!"https".equals(req.getUrl().getScheme()) ||
                    (req.isForMainFrame() && origin(req.getUrl().toString()).isEmpty())) return MainActivity.deny();
                return null;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                String site = origin(url);
                if (site.isEmpty()) { view.stopLoading(); fail(view, "DENIED"); return; }
                if (view == visible) {
                    address.setText(site);
                    if (prompt != null) forget();
                }
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (dashboard != view || verified || !url.equals(view.getUrl())) return;
                if (adfs(url) && visible != view) finish("", "LOGIN_REQUIRED");
                else if (adfs(url) && staged != null && prompt == null) confirm(view);
                else verify(view);
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail(view, "NETWORK");
            }
        });
        return page;
    }

    private void fail(WebView page, String error) {
        if (dashboard == page && !verified) finish("", error);
        else if (visible == page) address.setText("无法打开此页面 / Page unavailable");
    }

    private void verify(WebView page) {
        if (dashboard != page || verified || checking || !canvas(page.getUrl())) return;
        if (Uri.parse(page.getUrl()).getPath().matches("^/(login|saml|oauth|auth)(/.*)?$")) return;
        checking = true;
        String url = page.getUrl();
        message(page, "/api/v1/users/self", (result, error) -> {
            if (dashboard != page || verified) return;
            checking = false;
            if (url.equals(page.getUrl())) {
                try {
                    String id = new JSONObject(result).getJSONObject("json").getString("id");
                    if (id.matches("[1-9][0-9]*")) { finish(id, ""); return; }
                } catch (Exception ignored) { }
                if (visible != page) { finish("", "LOGIN_REQUIRED"); return; }
            }
            handler.postDelayed(() -> verify(page), 2000);
        });
    }

    private void confirm(WebView page) {
        prompt = new AlertDialog.Builder(activity)
            .setTitle("adfs.polyu.edu.hk")
            .setMessage("PolyFlow 将使用电脑传来的账号密码，在 https://adfs.polyu.edu.hk/adfs/ls/ 填写并提交一次。二次验证由你完成。\n\nPolyFlow will fill and submit your school login once at the address above. Complete any additional verification yourself.")
            .setPositiveButton("确认并登录 / Sign in", (dialog, button) -> {
                if (visible != page || !adfs(page.getUrl())) { forget(); return; }
                message(page, "", (result, error) -> {
                    if (dashboard == page) forget();
                });
            })
            .setNegativeButton("手动登录 / Manual", (dialog, button) -> forget())
            .setOnCancelListener(dialog -> forget())
            .show();
    }

    // A fresh port targets one origin and one document. Credentials never appear in evaluated scripts.
    private void message(WebView page, String path, Reply reply) {
        message(page, path, null, reply);
    }

    private void message(WebView page, String path, Materials.Chunks chunks, Reply reply) {
        String url = page.getUrl();
        String site = origin(url);
        String nonce = UUID.randomUUID().toString();
        WebMessagePort[] ports = page.createWebMessageChannel();
        Runnable timeout = () -> { ports[0].close(); reply.send("", "NETWORK"); };
        handler.postDelayed(timeout, chunks == null ? 26000 : 60000);
        ports[0].setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort port, WebMessage incoming) {
                String data = incoming.getData();
                String value = "", error = "NETWORK";
                if (dashboard == page && url.equals(page.getUrl()) && data != null) {
                    // The confirmation dialog can still own focus while it dismisses.
                    if (path.isEmpty() && "READY".equals(data) && visible == page && adfs(url) &&
                        staged != null && SystemClock.elapsedRealtime() < expires &&
                        page.isShown() && page.getWindowVisibility() == View.VISIBLE) {
                        port.postMessage(new WebMessage(staged.toString()));
                        error = "";
                    } else if (chunks != null && canvas(url)) {
                        if (data.startsWith("file:")) {
                            try { chunks.add(data.substring(5)); return; }
                            catch (Exception e) { error = "FILE_RESPONSE"; }
                        } else if ("DONE".equals(data)) error = "";
                        else if (data.matches("FOLLOW|LOGIN_REQUIRED|DENIED|NOT_FOUND|LIMIT|FILE_RESPONSE")) error = data;
                    } else if (!path.isEmpty() && canvas(url)) {
                        if (data.startsWith("{") && data.length() <= 12 * 1024 * 1024) {
                            value = data;
                            error = "";
                        } else if (data.matches("LOGIN_REQUIRED|DENIED|NOT_FOUND")) error = data;
                    }
                }
                handler.removeCallbacks(timeout);
                port.close();
                reply.send(value, error);
            }
        });
        String call = script + "(" + JSONObject.quote(nonce) + "," + JSONObject.quote(site) + "," +
            JSONObject.quote(path) + ")";
        page.evaluateJavascript(call, ready -> {
            if (!"true".equals(ready) || dashboard != page || !url.equals(page.getUrl())) {
                handler.removeCallbacks(timeout);
                timeout.run();
                ports[1].close();
                return;
            }
            page.postWebMessage(new WebMessage(nonce, new WebMessagePort[] {ports[1]}), Uri.parse(site));
        });
    }

    private void show(WebView page) {
        visible = page;
        panel = new LinearLayout(activity);
        panel.setBackgroundColor(0xffffffff);
        panel.setOrientation(LinearLayout.VERTICAL);
        LinearLayout bar = new LinearLayout(activity);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        Button back = new Button(activity);
        back.setText("返回 / Back");
        back.setOnClickListener(v -> close());
        address = new TextView(activity);
        address.setTextColor(0xff0f172a);
        address.setGravity(Gravity.CENTER);
        address.setText(CANVAS);
        bar.addView(back);
        bar.addView(address, -1, -2);
        panel.addView(bar, -1, -2);
        panel.addView(page, -1, -1);
        root.addView(panel, -1, -1);
        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    private void hide() {
        panel.removeView(visible);
        root.removeView(panel);
        panel = null;
        visible = null;
        activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    void forget() {
        staged = null;
        if (prompt != null) prompt.dismiss();
        prompt = null;
    }

    private void finish(String id, String error) {
        forget();
        if (visible != null && visible == dashboard) hide();
        if (error.isEmpty()) {
            verified = true;
            CookieManager.getInstance().flush();
        } else if (dashboard != null) {
            dashboard.destroy();
            dashboard = null;
            verified = checking = false;
        }
        List<Reply> pending = new ArrayList<>(waiting);
        waiting.clear();
        for (Reply reply : pending) reply.send(id, error);
    }

    boolean close() {
        if (visible == null) return false;
        if (visible == dashboard) finish("", "CANCELLED");
        else {
            WebView page = visible;
            hide();
            page.destroy();
        }
        return true;
    }

    void destroy() {
        close();
        finish("", "CANCELLED");
    }

    void logout(Reply reply) {
        if (dashboard != null) dashboard.clearCache(true);
        destroy();
        CookieManager.getInstance().removeAllCookies(success -> {
            CookieManager.getInstance().flush();
            reply.send("", "");
        });
    }
}
