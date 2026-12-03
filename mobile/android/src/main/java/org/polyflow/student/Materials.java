package org.polyflow.student;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Base64;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;

import org.polyflow.student.MainActivity.Reply;

final class Materials {
    static final int SAVE = 2;
    private static final int LIMIT = 20 * 1024 * 1024, CHUNK = 256 * 1024;
    private final MainActivity activity;
    private final School school;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler timer = new Handler();
    private Chunks incoming, outgoing;
    private Redirect redirect;
    private String filename;
    private int expected;
    private Reply saveReply;

    Materials(MainActivity activity, School school) {
        this.activity = activity;
        this.school = school;
    }

    static final class Chunks {
        private final ArrayDeque<byte[]> blocks = new ArrayDeque<>();
        private int total, sent;
        private boolean ready;

        void add(String encoded) {
            if (encoded.length() > 350000) throw new IllegalArgumentException();
            add(Base64.getDecoder().decode(encoded));
        }

        private void add(byte[] block) {
            if (block.length < 1 || block.length > CHUNK || total % CHUNK != 0 || total + block.length > LIMIT) {
                throw new IllegalArgumentException();
            }
            if (total == 0) {
                String prefix = new String(block, 0, Math.min(block.length, 1024), StandardCharsets.UTF_8);
                if (prefix.matches("(?is)^\\s*<(?:!doctype html|html|form)\\b.*")) throw new IllegalArgumentException();
            }
            blocks.add(block);
            total += block.length;
        }
    }

    private static boolean fileHost(String host) {
        return host.endsWith(".inscloudgate.net") || host.endsWith(".canvas-user-content.com") ||
            host.equals("files.instructure.com") || host.endsWith(".files.instructure.com") ||
            host.matches("instructure-uploads(?:-(?:2|eu|apse1|apse2|fra|pdx|yul))?\\.s3(?:[.-][a-z0-9-]+)?\\.amazonaws\\.com");
    }

    private static boolean secure(URI url) {
        return "https".equals(url.getScheme()) && url.getHost() != null && url.getRawUserInfo() == null &&
            url.getRawFragment() == null && (url.getPort() == -1 || url.getPort() == 443);
    }

    private static boolean login(URI url) {
        String host = url.getHost();
        return "adfs.polyu.edu.hk".equals(host) || "login.microsoftonline.com".equals(host) ||
            "sso.canvaslms.com".equals(host) || (School.canvas(url.toString()) &&
            url.getRawPath().matches("(?i)^/(login|saml2?|oauth|auth)(/.*)?$"));
    }

    void fetch(String data, Reply reply) {
        String site = school.canvasSite();
        if (site.isEmpty()) { reply.send("", "LOGIN_REQUIRED"); return; }
        if (incoming != null && !incoming.ready) { reply.send("", "BUSY"); return; }
        try {
            JSONObject json = new JSONObject(data);
            String course = json.getString("courseId"), file = json.getString("fileId");
            if (!course.matches("[1-9][0-9]{0,19}") || !file.matches("[1-9][0-9]{0,19}")) throw new IllegalArgumentException();
            URI url = URI.create(site + "/").resolve(json.getString("url"));
            Chunks chunks = new Chunks();
            incoming = chunks;
            Reply finish = (unused, error) -> {
                if (incoming != chunks) { reply.send("", "CANCELLED"); return; }
                if (!error.isEmpty() || chunks.total == 0 || !site.equals(school.canvasSite())) {
                    incoming = null;
                    reply.send("", error.isEmpty() ? "FILE_RESPONSE" : error);
                    return;
                }
                chunks.ready = true;
                timer.postDelayed(() -> { if (incoming == chunks) incoming = null; }, 60000);
                more("0", reply);
            };
            fetchUrl(url, course, file, chunks, 0, finish);
        } catch (Exception e) { incoming = null; reply.send("", "FILE_ROUTE"); }
    }

    private void fetchUrl(URI url, String course, String file, Chunks chunks, int hop, Reply finish) {
        String site = school.canvasSite();
        if (incoming != chunks || site.isEmpty()) { finish.send("", "CANCELLED"); return; }
        String blocked = hop == 0 ? "FILE_ROUTE" : "FILE_REDIRECT";
        if (hop > 5 || !secure(url)) { finish.send("", blocked); return; }
        if (login(url)) { finish.send("", "LOGIN_REQUIRED"); return; }
        if (fileHost(url.getHost())) { download(url, chunks, hop, finish); return; }
        String path = url.getRawPath();
        String allowed = "/files/" + file + "/download";
        if (!School.canvas(url.toString()) || !(path.equals(allowed) || path.equals("/courses/" + course + allowed)) ||
            (hop > 0 && !URI.create(site).getHost().equals(url.getHost()))) {
            finish.send("", blocked);
            return;
        }
        String route = path + (url.getRawQuery() == null ? "" : "?" + url.getRawQuery());
        school.file(route, chunks, (result, error) -> {
            if (!"FOLLOW".equals(error) || incoming != chunks) { finish.send("", error); return; }
            if (hop == 5 || chunks.total != 0) { finish.send("", "FILE_REDIRECT"); return; }
            redirect = new Redirect(site + route, (next, failure) -> {
                if (!failure.isEmpty()) { finish.send("", failure); return; }
                try { fetchUrl(URI.create(next), course, file, chunks, hop + 1, finish); }
                catch (Exception e) { finish.send("", "FILE_REDIRECT"); }
            });
        });
    }

    // The browser may need its own Canvas session to obtain a signed file URL.
    // Load only the approved GET. Cancel every redirect before following it.
    private final class Redirect extends WebViewClient {
        final WebView view = new WebView(activity);
        final Handler handler = new Handler();
        final Reply reply;
        final String source;
        boolean done;

        Redirect(String source, Reply reply) {
            this.source = source;
            this.reply = reply;
            WebSettings settings = view.getSettings();
            settings.setJavaScriptEnabled(false);
            settings.setAllowContentAccess(false);
            settings.setAllowFileAccess(false);
            settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
            view.setWebViewClient(this);
            handler.postDelayed(() -> finish("", "NETWORK"), 25000);
            view.loadUrl(source);
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return MainActivity.deny();
            if (!"GET".equals(request.getMethod()) || !source.equals(request.getUrl().toString())) {
                handler.post(() -> finish("", "FILE_REDIRECT"));
                return MainActivity.deny();
            }
            return null;
        }

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (request.isForMainFrame()) {
                if (request.isRedirect() && "GET".equals(request.getMethod())) finish(request.getUrl().toString(), "");
                else finish("", "FILE_REDIRECT");
            }
            return true;
        }

        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (!request.isForMainFrame()) return;
            int status = response.getStatusCode();
            String error = "FILE_RESPONSE";
            if (status == 401) error = "LOGIN_REQUIRED";
            if (status == 403 || status == 423) error = "DENIED";
            if (status == 404 || status == 410) error = "NOT_FOUND";
            if (status >= 500) error = "NETWORK";
            finish("", error);
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) finish("", "NETWORK");
        }

        @Override public void onPageFinished(WebView view, String url) { finish("", "FILE_RESPONSE"); }

        void finish(String url, String error) {
            if (done) return;
            done = true;
            handler.removeCallbacksAndMessages(null);
            handler.post(() -> {
                if (redirect == this) redirect = null;
                view.stopLoading();
                view.destroy();
                reply.send(url, error);
            });
        }
    }

    private void download(URI url, Chunks chunks, int hop, Reply finish) {
        worker.execute(() -> {
            String error;
            try { error = downloadFile(url, chunks, hop); }
            catch (IllegalArgumentException e) { error = "FILE_RESPONSE"; }
            catch (Exception e) { error = "NETWORK"; }
            String result = error;
            activity.runOnUiThread(() -> finish.send("", result));
        });
    }

    // Signed URLs work without browser cookies. Check every hop, and never return
    // to a tenant after reaching a file host. WebView cookies remain in WebView.
    private static String downloadFile(URI url, Chunks chunks, int hop) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 60000;
        for (; hop <= 5; hop++) {
            if (!secure(url) || !fileHost(url.getHost())) return "FILE_REDIRECT";
            if (android.os.SystemClock.elapsedRealtime() >= deadline) return "NETWORK";
            HttpsURLConnection conn = (HttpsURLConnection) url.toURL().openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(20000);
            try {
                int status = conn.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    try { url = url.resolve(conn.getHeaderField("Location")); }
                    catch (Exception e) { return "FILE_REDIRECT"; }
                    continue;
                }
                if (status == 401 || status == 403 || status == 404 || status == 410) return "FILE_LINK_EXPIRED";
                if (status != 200) return status >= 500 ? "NETWORK" : "FILE_RESPONSE";
                String type = conn.getContentType();
                if (type != null && type.toLowerCase(Locale.ROOT).contains("text/html")) return "FILE_RESPONSE";
                if (conn.getContentLengthLong() > LIMIT) return "LIMIT";
                try (InputStream stream = conn.getInputStream()) {
                    byte[] block = new byte[CHUNK];
                    int count = 0, n;
                    while ((n = stream.read(block, count, CHUNK - count)) != -1) {
                        if (android.os.SystemClock.elapsedRealtime() >= deadline) return "NETWORK";
                        count += n;
                        if (chunks.total + count > LIMIT) return "LIMIT";
                        if (count == CHUNK) {
                            chunks.add(block);
                            block = new byte[CHUNK];
                            count = 0;
                        }
                    }
                    if (count > 0) chunks.add(Arrays.copyOf(block, count));
                }
                return "";
            } finally { conn.disconnect(); }
        }
        return "FILE_REDIRECT";
    }

    void more(String offset, Reply reply) {
        Chunks chunks = incoming;
        if (chunks == null || !chunks.ready || !Integer.toString(chunks.sent).equals(offset)) {
            reply.send("", "FILE_RESPONSE");
            return;
        }
        byte[] block = chunks.blocks.remove();
        chunks.sent += block.length;
        if (chunks.sent == chunks.total) incoming = null;
        String encoded = Base64.getEncoder().encodeToString(block);
        reply.send("{\"total\":" + chunks.total + ",\"bytes\":\"" + encoded + "\"}", "");
    }

    private static String mime(String filename) {
        String name = filename.toLowerCase(Locale.ROOT);
        if (name.endsWith(".pdf")) return "application/pdf";
        if (name.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (name.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        if (name.endsWith(".txt")) return "text/plain";
        throw new IllegalArgumentException();
    }

    void save(String data, Reply reply) {
        if (saveReply != null) { reply.send("", "BUSY"); return; }
        try {
            JSONObject part = new JSONObject(data);
            int offset = part.getInt("offset"), total = part.getInt("total");
            String name = part.getString("name"), type = part.getString("mime");
            if (total <= 0 || total > LIMIT || !name.matches("[^/\\\\\\p{Cntrl}]{1,180}") ||
                name.startsWith(".") || !mime(name).equals(type)) throw new IllegalArgumentException();
            if (offset == 0) {
                Chunks chunks = new Chunks();
                outgoing = chunks;
                expected = total;
                filename = name;
                timer.postDelayed(() -> {
                    if (outgoing == chunks && saveReply == null) outgoing = null;
                }, 60000);
            }
            if (outgoing == null || !name.equals(filename) || expected != total || outgoing.total != offset) {
                throw new IllegalArgumentException();
            }
            outgoing.add(part.getString("bytes"));
            if (outgoing.total != Math.min(offset + CHUNK, total)) throw new IllegalArgumentException();
            if (outgoing.total < total) { reply.send("", ""); return; }
            Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name);
            activity.startActivityForResult(picker, SAVE);
            saveReply = reply;
        } catch (Exception e) {
            outgoing = null;
            reply.send("", "DENIED");
        }
    }

    void saved(int result, Intent intent) {
        Reply reply = saveReply;
        Chunks chunks = outgoing;
        outgoing = null;
        saveReply = null;
        if (reply == null) return;
        Uri uri = intent == null ? null : intent.getData();
        if (result != Activity.RESULT_OK || uri == null || chunks == null) { reply.send("", "CANCELLED"); return; }
        if (!"content".equals(uri.getScheme())) { reply.send("", "DENIED"); return; }
        worker.execute(() -> {
            try (OutputStream output = activity.getContentResolver().openOutputStream(uri, "wt")) {
                if (output == null) throw new IOException();
                while (!chunks.blocks.isEmpty()) output.write(chunks.blocks.remove());
            } catch (Exception e) { reply.send("", "DENIED"); return; }
            reply.send("", "");
        });
    }

    void clear() {
        if (redirect != null) redirect.finish("", "CANCELLED");
        incoming = outgoing = null;
        timer.removeCallbacksAndMessages(null);
    }

    void destroy() { clear(); worker.shutdownNow(); }
}
