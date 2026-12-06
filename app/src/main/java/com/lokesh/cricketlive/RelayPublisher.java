package com.lokesh.cricketlive;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Online backup link: sends the (already compressed) score to a free ntfy.sh topic,
 * so the overlay can also be opened from the internet if Larix blocks local http links.
 * Coalesces updates: at most one send every 2 seconds, always the newest score.
 */
public class RelayPublisher {
    private final ScheduledExecutorService exec = Executors.newSingleThreadScheduledExecutor();
    private volatile String topic = null;
    private volatile String pending = null;
    private volatile boolean scheduled = false;
    private volatile long lastSent = 0;
    private volatile String lastError = "";
    private volatile int sent = 0;

    public void setTopic(String t) { topic = (t == null || t.trim().isEmpty()) ? null : t.trim(); }
    public String getTopic() { return topic; }
    public int sentCount() { return sent; }
    public String lastError() { return lastError; }

    public void publish(String payload) {
        if (topic == null || payload == null) return;
        pending = payload;
        synchronized (this) {
            if (scheduled) return;
            scheduled = true;
        }
        long wait = Math.max(0, 2000 - (System.currentTimeMillis() - lastSent));
        exec.schedule(this::flush, wait, TimeUnit.MILLISECONDS);
    }

    private void flush() {
        synchronized (this) { scheduled = false; }
        String body = pending, t = topic;
        if (body == null || t == null) return;
        pending = null;
        lastSent = System.currentTimeMillis();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("https://ntfy.sh/" + t).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            try (OutputStream o = c.getOutputStream()) { o.write(b); }
            int code = c.getResponseCode();
            if (code >= 200 && code < 300) { sent++; lastError = ""; }
            else lastError = "HTTP " + code;
        } catch (Exception e) {
            lastError = e.getClass().getSimpleName() + ": " + e.getMessage();
            pending = pending == null ? body : pending; // retry with newest on next update
        } finally {
            if (c != null) c.disconnect();
        }
    }

    public void shutdown() { exec.shutdownNow(); }
}
