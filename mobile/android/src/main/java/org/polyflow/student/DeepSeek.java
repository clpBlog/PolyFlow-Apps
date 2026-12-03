package org.polyflow.student;

import android.app.AlertDialog;
import android.os.Handler;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.util.AtomicFile;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;

import org.polyflow.student.MainActivity.Reply;

final class DeepSeek {
    private static final String ALIAS = "polyflow-deepseek";
    private static final String KEY_PATTERN = "[A-Za-z0-9._-]{12,512}";
    private final MainActivity activity;
    private final AtomicFile file;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler timer = new Handler();
    private AlertDialog approval;
    private Reply pendingImport;

    DeepSeek(MainActivity activity) {
        this.activity = activity;
        file = new AtomicFile(new File(activity.getNoBackupFilesDir(), "deepseek.key"));
    }

    private static KeyStore store() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    void status(Reply reply) {
        worker.execute(() -> {
            try {
                boolean ready = file.getBaseFile().isFile() && store().containsAlias(ALIAS);
                reply.send(Boolean.toString(ready), "");
            } catch (Exception e) { reply.send("false", ""); }
        });
    }

    void setup(Reply reply) {
        cancelImport();
        EditText input = new EditText(activity);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        input.setSingleLine();
        input.setSaveEnabled(false);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        input.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        input.setHint("DeepSeek API Key");
        AlertDialog dialog = new AlertDialog.Builder(activity)
            .setTitle("DeepSeek")
            .setMessage("密钥加密保存在这台手机。\nYour key is encrypted on this phone.")
            .setView(input)
            .setNegativeButton(android.R.string.cancel, (d, b) -> reply.send("", "CANCELLED"))
            .setOnCancelListener(d -> reply.send("", "CANCELLED"))
            .setPositiveButton("保存 / Save", (d, b) -> {
                String value = input.getText().toString().trim();
                if (!value.matches(KEY_PATTERN)) { reply.send("", "AI_KEY"); return; }
                worker.execute(() -> {
                    try { save(value); reply.send("", ""); }
                    catch (Exception e) { reply.send("", "AI_KEY"); }
                });
            }).create();
        dialog.setOnDismissListener(d -> input.getText().clear());
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }

    void importKey(Pairing.TransferKey key, String sealed, Reply reply) {
        cancelImport();
        if (key.remaining() <= 0 || sealed.length() > 16384) { reply.send("", "AI_KEY"); return; }
        boolean replace = file.getBaseFile().isFile();
        String message = "将电脑上的 DeepSeek 密钥加密保存在这台手机？手机之后的调用由电脑上该密钥所属的 DeepSeek 账号付费。"
            + (replace ? "这将替换手机现有密钥。" : "")
            + "\n\nSave your computer’s DeepSeek key on this phone? Requests will be billed to the DeepSeek account linked to that key."
            + (replace ? " This replaces the key already on this phone." : "");
        approval = new AlertDialog.Builder(activity)
            .setTitle("DeepSeek")
            .setMessage(message)
            .setNegativeButton(android.R.string.cancel, (d, b) -> finishImport(reply, "CANCELLED"))
            .setOnCancelListener(d -> finishImport(reply, "CANCELLED"))
            .setPositiveButton(replace ? "替换 / Replace" : "保存 / Save", (d, b) ->
                worker.execute(() -> acceptImport(key, sealed, reply, replace))).create();
        pendingImport = reply;
        timer.postDelayed(() -> finishImport(reply, "LINK_CLOSED"), key.remaining());
        approval.show();
    }

    // Decrypt only after consent. Serialize the final commit with disconnect,
    // so a queued operation cannot replace a key after permission is revoked.
    private synchronized void acceptImport(Pairing.TransferKey key, String sealed, Reply reply, boolean replace) {
        if (pendingImport != reply) return;
        String result = "AI_KEY";
        try {
            JSONObject payload = key.open(sealed, "polyflow.deepseek.v1");
            String value = (String) payload.get("apiKey");
            if (value.matches(KEY_PATTERN) && (replace || !file.getBaseFile().isFile())) {
                save(value);
                result = "";
            }
        } catch (Exception ignored) { }
        finishImport(reply, result);
    }

    private synchronized void finishImport(Reply reply, String error) {
        if (pendingImport != reply) return;
        pendingImport = null;
        timer.removeCallbacksAndMessages(null);
        AlertDialog dialog = approval;
        approval = null;
        activity.runOnUiThread(dialog::dismiss);
        reply.send("", error);
    }

    synchronized void cancelImport() {
        if (pendingImport != null) finishImport(pendingImport, "LINK_CLOSED");
    }

    private void save(String value) throws Exception {
        SecretKey key = (SecretKey) store().getKey(ALIAS, null);
        if (key == null) {
            KeyGenerator generator = KeyGenerator.getInstance("AES", "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            key = generator.generateKey();
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        FileOutputStream out = file.startWrite();
        try {
            out.write(cipher.getIV());
            out.write(encrypted);
            out.getFD().sync();
            file.finishWrite(out);
        } catch (Exception e) {
            file.failWrite(out);
            throw e;
        }
    }

    private String read() throws Exception {
        byte[] record = file.readFully();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, store().getKey(ALIAS, null), new GCMParameterSpec(128, record, 0, 12));
        return new String(cipher.doFinal(record, 12, record.length - 12), StandardCharsets.UTF_8);
    }

    void clear(Reply reply) {
        cancelImport();
        worker.execute(() -> {
            try {
                store().deleteEntry(ALIAS);
                file.delete();
                reply.send("", "");
            } catch (Exception e) { reply.send("", "AI_KEY"); }
        });
    }

    private static byte[] payload(String data) throws Exception {
        if (data.length() > 1024 * 1024) throw new IllegalArgumentException();
        JSONObject request = new JSONObject(data);
        int limit = request.getInt("maxTokens");
        JSONArray messages = request.getJSONArray("messages");
        if (limit < 1 || limit > 8192 || messages.length() < 1 || messages.length() > 256) {
            throw new IllegalArgumentException();
        }
        int length = 0;
        JSONArray clean = new JSONArray();
        for (int i = 0; i < messages.length(); i++) {
            JSONObject entry = messages.getJSONObject(i);
            String role = entry.getString("role");
            String text = (String) entry.get("content");
            length += text.length();
            if (!role.matches("system|user|assistant") || length > 131072) throw new IllegalArgumentException();
            clean.put(new JSONObject().put("role", role).put("content", text));
        }
        JSONObject body = new JSONObject().put("messages", clean).put("max_tokens", limit)
            .put("model", "deepseek-flash").put("thinking", new JSONObject().put("type", "disabled"));
        if (request.optBoolean("json")) body.put("response_format", new JSONObject().put("type", "json_object"));
        return body.toString().getBytes(StandardCharsets.UTF_8);
    }

    void complete(String data, Reply reply) {
        worker.execute(() -> {
            byte[] body;
            String key;
            try { body = payload(data); }
            catch (Exception e) { reply.send("", "AI_LIMIT"); return; }
            try { key = read(); }
            catch (Exception e) { reply.send("", "AI_KEY"); return; }
            HttpsURLConnection connection = null;
            try {
                URL url = new URL("https://api.deepseek.com/chat/completions");
                connection = (HttpsURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(90000);
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Authorization", "Bearer " + key);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setFixedLengthStreamingMode(body.length);
                try (OutputStream output = connection.getOutputStream()) { output.write(body); }
                int status = connection.getResponseCode();
                if (status != 200) {
                    String error = "NETWORK";
                    if (status == 401) error = "AI_KEY";
                    else if (status == 402) error = "AI_BALANCE";
                    else if (status == 403 || status == 423) error = "AI_DENIED";
                    else if (status == 413 || status == 429) error = "AI_LIMIT";
                    reply.send("", error);
                    return;
                }
                try (InputStream in = connection.getInputStream()) {
                    ByteArrayOutputStream result = new ByteArrayOutputStream();
                    byte[] buffer = new byte[8192];
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        if (result.size() + n > 1024 * 1024) { reply.send("", "AI_LIMIT"); return; }
                        result.write(buffer, 0, n);
                    }
                    JSONObject first = new JSONObject(result.toString("UTF-8")).getJSONArray("choices").getJSONObject(0);
                    if ("length".equals(first.optString("finish_reason"))) { reply.send("", "AI_LIMIT"); return; }
                    String content = (String) first.getJSONObject("message").get("content");
                    if (content.trim().isEmpty() || content.contains(key)) { reply.send("", "AI_DENIED"); return; }
                    reply.send(content, "");
                }
            } catch (Exception e) { reply.send("", "NETWORK"); }
            finally { if (connection != null) connection.disconnect(); }
        });
    }

    void destroy() { worker.shutdownNow(); }
}
