package org.polyflow.student;

import org.json.JSONObject;
import android.os.SystemClock;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.spec.MGF1ParameterSpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;

final class Pairing {
    private static final int MAX_PACKET = 2 * 1024 * 1024;
    private static final String BYTE = "(?:0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])";
    private static final Pattern QR = Pattern.compile(
        "polyflow-pair://((?:10\\." + BYTE + "|172\\.(?:1[6-9]|2[0-9]|3[01])|192\\.168)\\."
        + BYTE + "\\." + BYTE + "):([1-9][0-9]{3,4})/#[A-Za-z0-9_-]{64}");
    private final URL endpoint;
    TransferKey loginKey, aiKey;

    Pairing(String code) throws Exception {
        Matcher parsed = QR.matcher(code);
        if (!parsed.matches()) throw new IllegalArgumentException();
        int port = Integer.parseInt(parsed.group(2));
        if (port < 1024 || port > 65535) throw new IllegalArgumentException();
        endpoint = new URL("http", parsed.group(1), port, "/exchange");
    }

    // Only ciphertext passes through this channel. Never follow a Location or consult a proxy.
    String exchange(String packet) throws Exception {
        if (packet.length() > MAX_PACKET || !packet.matches("[A-Za-z0-9+/=_-]+")) {
            throw new IllegalArgumentException();
        }
        HttpURLConnection conn = (HttpURLConnection) endpoint.openConnection(Proxy.NO_PROXY);
        conn.setUseCaches(false);
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(60000);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("X-PolyFlow", "1");
        conn.setRequestProperty("Accept-Encoding", "identity");
        conn.setRequestProperty("Content-Type", "text/plain");
        conn.setFixedLengthStreamingMode(packet.length());
        try {
            try (OutputStream out = conn.getOutputStream()) {
                out.write(packet.getBytes(StandardCharsets.US_ASCII));
            }
            if (conn.getResponseCode() != 200 || conn.getContentLengthLong() > MAX_PACKET) throw new IOException();
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream payload = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    if (payload.size() + n > MAX_PACKET) throw new IOException();
                    payload.write(buffer, 0, n);
                }
                return payload.toString("US-ASCII");
            }
        } finally {
            conn.disconnect();
        }
    }

    JSONObject consume(String packet) throws Exception {
        TransferKey key = loginKey;
        loginKey = null;
        if (key == null) throw new IllegalArgumentException();
        JSONObject account = key.open(packet, "");
        for (String field : new String[] { "netid", "password" }) {
            if (!(account.opt(field) instanceof String) || account.getString(field).isEmpty() ||
                account.getString(field).length() > (field.equals("netid") ? 160 : 1024)) {
                throw new IllegalArgumentException();
            }
        }
        return account;
    }

    // Independent key per purpose. A failed decryption also consumes the key.
    static final class TransferKey {
        private PrivateKey key;
        private long expires;

        String generate() throws Exception {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(2048);
            KeyPair pair = generator.generateKeyPair();
            key = pair.getPrivate();
            expires = SystemClock.elapsedRealtime() + 180000;
            return Base64.getEncoder().encodeToString(pair.getPublic().getEncoded());
        }

        long remaining() { return expires - SystemClock.elapsedRealtime(); }

        JSONObject open(String packet, String purpose) throws Exception {
            PrivateKey once = key;
            key = null;
            if (once == null || remaining() <= 0 || packet.length() > 16384) throw new IllegalArgumentException();
            return decrypt(once, packet, purpose);
        }
    }

    private static JSONObject decrypt(PrivateKey key, String packet, String purpose) throws Exception {
        byte[] envelope = Base64.getDecoder().decode(packet);
        if (envelope.length <= 284) throw new IllegalArgumentException();
        Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        rsa.init(Cipher.DECRYPT_MODE, key, new OAEPParameterSpec(
            "SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        byte[] secret = rsa.doFinal(envelope, 0, 256);
        byte[] plain = null;
        try {
            if (secret.length != 32) throw new IllegalArgumentException();
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.DECRYPT_MODE, new SecretKeySpec(secret, "AES"),
                new GCMParameterSpec(128, envelope, 256, 12));
            if (!purpose.isEmpty()) aes.updateAAD(purpose.getBytes(StandardCharsets.UTF_8));
            plain = aes.doFinal(envelope, 268, envelope.length - 268);
            return new JSONObject(new String(plain, StandardCharsets.UTF_8));
        } finally {
            Arrays.fill(secret, (byte) 0);
            if (plain != null) Arrays.fill(plain, (byte) 0);
        }
    }
}
