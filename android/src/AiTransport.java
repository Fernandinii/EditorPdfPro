package io.github.jceronch1.pliego;

import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** JSON-only provider transport. The document and HTML cannot choose arbitrary destinations. */
public final class AiTransport {
    private static final Set<String> CLOUD = new HashSet<>(Arrays.asList(
            "https://api.openai.com/v1/responses",
            "https://api.anthropic.com/v1/messages",
            "https://generativelanguage.googleapis.com/v1beta/interactions",
            "https://api.deepseek.com/chat/completions",
            "https://openrouter.ai/api/v1/chat/completions"));
    private static final Set<String> HEADERS = new HashSet<>(Arrays.asList(
            "authorization", "x-api-key", "anthropic-version", "api-revision", "x-goog-api-key"));
    private static final Pattern OLLAMA = Pattern.compile(
            "http://(localhost|[0-9]{1,3}(?:\\.[0-9]{1,3}){3}):11434/api/(tags|show|chat|embed)");
    private static final int MAX_RESPONSE = 16 * 1024 * 1024;
    private final WebView editor;
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private final ConcurrentHashMap<Integer, Call> active = new ConcurrentHashMap<>();
    private volatile boolean closed;

    private static final class Call {
        volatile HttpURLConnection socket;
        volatile boolean cancelled;

        void cancel() {
            cancelled = true;
            HttpURLConnection connection = socket;
            if (connection != null) connection.disconnect();
        }
    }

    AiTransport(WebView editor) {
        this.editor = editor;
    }

    private static boolean isLocal(String url, String method) {
        Matcher match = OLLAMA.matcher(url);
        if (!match.matches()) return false;
        if (!("tags".equals(match.group(2)) ? "GET" : "POST").equals(method)) return false;
        String host = match.group(1);
        if ("localhost".equals(host) || "127.0.0.1".equals(host)) return true;
        String[] fields = host.split("\\.");
        for (String part : fields) {
            if ((part.length() > 1 && part.startsWith("0")) || Integer.parseInt(part) > 255) return false;
        }
        int a = Integer.parseInt(fields[0]);
        int b = Integer.parseInt(fields[1]);
        return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168);
    }

    @JavascriptInterface
    public boolean request(int id, String url, String method, String headers, String body) {
        if (closed || active.size() >= 6 || id < 1 || url == null || headers == null || body == null
                || headers.length() > 16384 || body.length() > 4 * 1024 * 1024) return false;
        boolean local = isLocal(url, method);
        if (!local && !("POST".equals(method) && CLOUD.contains(url))) return false;
        Call call = new Call();
        if (active.putIfAbsent(id, call) != null) return false;
        pool.execute(() -> {
            try {
                run(call, id, local, url, method, headers, body);
            } catch (IOException | RuntimeException | JSONException e) {
                if (!call.cancelled) deliver(id, 0, "");
            } finally {
                active.remove(id);
                if (call.socket != null) call.socket.disconnect();
            }
        });
        return true;
    }

    private void run(Call call, int id, boolean local, String url, String method, String headers, String body)
            throws IOException, JSONException {
        if (call.cancelled) return;
        HttpURLConnection client = (HttpURLConnection) new URL(url).openConnection(Proxy.NO_PROXY);
        call.socket = client;
        if (call.cancelled) return;
        boolean tags = "GET".equals(method);
        client.setConnectTimeout(local ? 3500 : 15000);
        client.setReadTimeout(tags ? 4000 : 120000);
        client.setRequestMethod(method);
        client.setInstanceFollowRedirects(false);
        client.setUseCaches(false);
        client.setRequestProperty("Accept", "application/json");
        client.setRequestProperty("Content-Type", "application/json");
        if (!local) {
            JSONObject supplied = new JSONObject(headers);
            Iterator<String> names = supplied.keys();
            while (names.hasNext()) {
                String key = names.next();
                String value = supplied.getString(key);
                if (HEADERS.contains(key.toLowerCase(Locale.ROOT)) && value.matches("[ -~]{1,8192}")) {
                    client.setRequestProperty(key, value);
                }
            }
        }
        if (!tags) {
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            client.setDoOutput(true);
            client.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream stream = client.getOutputStream()) {
                stream.write(bytes);
            }
        }
        int status = client.getResponseCode();
        if (status < 200 || status >= 300) {
            if (!call.cancelled) deliver(id, status, "");
            return;
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        try (InputStream input = client.getInputStream()) {
            byte[] chunk = new byte[16384];
            int read;
            while ((read = input.read(chunk)) != -1) {
                if (call.cancelled) return;
                if (output.size() + read > MAX_RESPONSE) throw new IOException("Respuesta demasiado grande");
                output.write(chunk, 0, read);
            }
        }
        if (!call.cancelled) deliver(id, status, Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP));
    }

    private void deliver(int id, int status, String base64) {
        if (!closed) editor.post(() -> {
            if (!closed) editor.evaluateJavascript("window.pliegoReply(" + id + "," + status
                    + ",'" + base64 + "')", null);
        });
    }

    @JavascriptInterface
    public void cancel(int id) {
        Call call = active.get(id);
        if (call != null) call.cancel();
    }

    void close() {
        closed = true;
        for (Call call : active.values()) call.cancel();
        pool.shutdownNow();
    }
}
