package io.github.jceronch1.pliego;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Locale;

/** Stage the stream privately, then let the user choose where to publish it. */
public final class DocumentExport {
    private final Activity activity;
    private final WebView editor;
    private final File directory;
    private File file;
    private FileOutputStream staging;
    private long expected;
    private boolean choosing;
    private boolean writing;
    private boolean closed;

    DocumentExport(Activity activity, WebView editor, Bundle state) {
        this.activity = activity;
        this.editor = editor;
        directory = new File(activity.getCacheDir(), "exports");
        directory.mkdirs();
        String pending = state == null ? null : state.getString("staged");
        if (pending != null && pending.matches("pliego[0-9]+\\.tmp")) {
            file = new File(directory, pending);
            choosing = true;
            expected = state.getLong("bytes");
        }
        File[] leftovers = directory.listFiles();
        if (leftovers != null) {
            for (File item : leftovers) {
                if (!item.equals(file) && item.isFile()
                        && item.lastModified() < System.currentTimeMillis() - 3600000L) item.delete();
            }
        }
    }

    synchronized void remember(Bundle state) {
        if (choosing) {
            state.putString("staged", file.getName());
            state.putLong("bytes", expected);
        }
    }

    @JavascriptInterface
    public synchronized boolean beginExport(double bytes) {
        if (closed || file != null || !(bytes >= 0 && bytes <= Integer.MAX_VALUE)) return false;
        try {
            file = File.createTempFile("pliego", ".tmp", directory);
            expected = (long) bytes;
            staging = new FileOutputStream(file);
            return true;
        } catch (IOException unavailable) {
            discard();
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean appendExport(String chunk) {
        if (staging == null || chunk == null || chunk.length() > 262144) return false;
        try {
            byte[] bytes = Base64.decode(chunk, Base64.NO_WRAP);
            if (staging.getChannel().position() + bytes.length > expected) return false;
            staging.write(bytes);
            return true;
        } catch (IOException | IllegalArgumentException error) {
            discard();
            return false;
        }
    }

    @JavascriptInterface
    public synchronized void abortExport() {
        if (staging != null) discard();
    }

    @JavascriptInterface
    public synchronized boolean finishExport(String requestedName) {
        if (staging == null || requestedName == null) return false;
        String safe = requestedName.replaceAll("[\\p{Cntrl}\\\\/:*?\"<>|]", "_").trim();
        int dot = safe.lastIndexOf('.');
        String format = dot < 0 ? "" : safe.substring(dot + 1).toLowerCase(Locale.ROOT);
        String mime = mimeFor(format);
        if (mime == null || dot < 1) return false;
        final String title = safe.substring(0, Math.min(dot, 125)) + "." + format;
        try {
            staging.close();
            staging = null;
            if (file.length() != expected) {
                discard();
                return false;
            }
        } catch (IOException error) {
            discard();
            return false;
        }
        choosing = true;
        activity.runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(mime)
                        .putExtra(Intent.EXTRA_TITLE, title);
                activity.startActivityForResult(intent, MainActivity.SAVE);
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                complete("error");
            }
        });
        return true;
    }

    private static String mimeFor(String format) {
        switch (format) {
            case "pdf": return "application/pdf";
            case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            case "zip": return "application/zip";
            case "txt": return "text/plain";
            case "csv": return "text/csv";
            case "png": return "image/png";
            case "jpg":
            case "jpeg": return "image/jpeg";
            case "pliego": return "application/octet-stream";
            default: return null;
        }
    }

    synchronized void destination(Uri uri) {
        if (!choosing) return;
        choosing = false;
        if (uri == null) {
            complete("cancel");
            return;
        }
        writing = true;
        new Thread(() -> {
            try {
                copyTo(uri);
                complete("saved");
            } catch (IOException | RuntimeException error) {
                complete("error");
            }
        }, "pliego-save").start();
    }

    private void copyTo(Uri uri) throws IOException {
        try (FileInputStream input = new FileInputStream(file);
             OutputStream output = activity.getContentResolver().openOutputStream(uri, "w")) {
            if (output == null) throw new IOException("Destino inaccesible");
            byte[] bytes = new byte[65536];
            int count;
            long written = 0;
            while ((count = input.read(bytes)) > 0) {
                output.write(bytes, 0, count);
                written += count;
            }
            if (written != expected) throw new IOException("Copia incompleta");
            output.flush();
        }
    }

    private synchronized void complete(String status) {
        writing = false;
        choosing = false;
        discard();
        if (!closed) activity.runOnUiThread(() -> {
            if (activity.isDestroyed()) return;
            if (!status.equals("cancel")) {
                String message = status.equals("saved") ? "Archivo guardado." : "Android no pudo guardar el archivo.";
                Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
            }
            editor.evaluateJavascript("window.pliegoSaved && window.pliegoSaved('" + status + "')", null);
        });
    }

    private void discard() {
        if (staging != null) {
            try { staging.close(); } catch (IOException ignored) { }
            staging = null;
        }
        if (file != null) file.delete();
        file = null;
    }

    synchronized void close() {
        closed = true;
        if (!writing && (!choosing || activity.isFinishing())) discard();
    }
}
