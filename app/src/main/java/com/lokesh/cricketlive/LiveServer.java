package com.lokesh.cricketlive;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Tiny HTTP server (no libraries) that runs on the scorer phone.
 * - Serves overlay.html + js/css/fonts from the app's assets so Larix (on the camera phone) can load it.
 * - /events : Server-Sent Events stream with the live match state (pushed on every ball).
 * - /state  : latest state as JSON.
 * Pure Java so it can also be tested on a normal computer.
 */
public class LiveServer {

    public interface AssetSource {
        InputStream open(String path) throws IOException;
    }

    private final int port;
    private final AssetSource assets;
    private volatile String latest = null;
    private final List<Client> clients = new CopyOnWriteArrayList<>();
    private ServerSocket serverSocket;
    private ExecutorService pool;
    private ScheduledExecutorService pinger;
    private volatile boolean running = false;
    private volatile int requests = 0;

    private static final class Client {
        final Socket socket;
        final OutputStream out;
        Client(Socket s, OutputStream o) { socket = s; out = o; }
    }

    public LiveServer(int port, AssetSource assets) {
        this.port = port;
        this.assets = assets;
    }

    public synchronized void start() throws IOException {
        if (running) return;
        serverSocket = new ServerSocket();
        serverSocket.setReuseAddress(true);
        serverSocket.bind(new InetSocketAddress(port));
        pool = Executors.newCachedThreadPool();
        pinger = Executors.newSingleThreadScheduledExecutor();
        running = true;
        Thread t = new Thread(this::acceptLoop, "cls-accept");
        t.setDaemon(true);
        t.start();
        // keep SSE connections alive through phone hotspots / proxies
        pinger.scheduleWithFixedDelay(() -> broadcastRaw(": ping\n\n"), 15, 15, TimeUnit.SECONDS);
    }

    public synchronized void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) { }
        for (Client c : clients) closeQuietly(c.socket);
        clients.clear();
        if (pool != null) pool.shutdownNow();
        if (pinger != null) pinger.shutdownNow();
    }

    public boolean isRunning() { return running; }
    public int getPort() { return port; }
    public int clientCount() { return clients.size(); }
    public int requestCount() { return requests; }

    /** Called by the scorer on every change. */
    public void update(String json) {
        if (json == null) return;
        latest = json.replace("\r", "").replace("\n", " ");
        broadcastRaw("data: " + latest + "\n\n");
    }

    private void broadcastRaw(String msg) {
        byte[] bytes = msg.getBytes(StandardCharsets.UTF_8);
        for (Client c : clients) {
            try {
                synchronized (c) { c.out.write(bytes); c.out.flush(); }
            } catch (IOException e) {
                clients.remove(c);
                closeQuietly(c.socket);
            }
        }
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket s = serverSocket.accept();
                pool.execute(() -> handle(s));
            } catch (SocketException e) {
                if (!running) return;
            } catch (Exception ignored) { }
        }
    }

    private void handle(Socket s) {
        boolean keepOpen = false;
        try {
            s.setSoTimeout(15000);
            InputStream in = s.getInputStream();
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.ISO_8859_1));
            String line = r.readLine();
            if (line == null) { closeQuietly(s); return; }
            String[] parts = line.split(" ");
            String method = parts.length > 0 ? parts[0] : "GET";
            String path = parts.length > 1 ? parts[1] : "/";
            // skip headers
            String h;
            while ((h = r.readLine()) != null && !h.isEmpty()) { /* ignore */ }
            requests++;
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            path = java.net.URLDecoder.decode(path, "UTF-8");
            OutputStream out = s.getOutputStream();

            if ("OPTIONS".equals(method)) {
                writeHead(out, 204, "No Content", "text/plain", 0, true);
            } else if ("/events".equals(path)) {
                String head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\n"
                        + "Connection: keep-alive\r\nAccess-Control-Allow-Origin: *\r\nX-Accel-Buffering: no\r\n\r\n";
                out.write(head.getBytes(StandardCharsets.UTF_8));
                out.write("retry: 2000\n\n".getBytes(StandardCharsets.UTF_8));
                if (latest != null) out.write(("data: " + latest + "\n\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
                s.setSoTimeout(0);
                clients.add(new Client(s, out));
                keepOpen = true;
            } else if ("/state".equals(path)) {
                byte[] body = (latest == null ? "{}" : latest).getBytes(StandardCharsets.UTF_8);
                writeHead(out, 200, "OK", "application/json; charset=utf-8", body.length, true);
                out.write(body);
            } else if ("/ping".equals(path)) {
                byte[] body = ("{\"app\":\"cricket-live-scorer\",\"clients\":" + clients.size() + "}").getBytes(StandardCharsets.UTF_8);
                writeHead(out, 200, "OK", "application/json; charset=utf-8", body.length, true);
                out.write(body);
            } else {
                if ("/".equals(path)) path = "/overlay.html";
                if (path.contains("..") || path.contains("\\")) { notFound(out); }
                else {
                    byte[] body = readAsset("www" + path);
                    if (body == null) notFound(out);
                    else {
                        writeHead(out, 200, "OK", mime(path), body.length, true);
                        out.write(body);
                    }
                }
            }
            out.flush();
        } catch (Exception ignored) {
        } finally {
            if (!keepOpen) closeQuietly(s);
        }
    }

    private byte[] readAsset(String p) {
        try (InputStream is = assets.open(p)) {
            if (is == null) return null;
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    private static void notFound(OutputStream out) throws IOException {
        byte[] body = "Not found".getBytes(StandardCharsets.UTF_8);
        writeHead(out, 404, "Not Found", "text/plain", body.length, true);
        out.write(body);
    }

    private static void writeHead(OutputStream out, int code, String msg, String type, int len, boolean cors) throws IOException {
        String head = "HTTP/1.1 " + code + " " + msg + "\r\nContent-Type: " + type + "\r\nContent-Length: " + len
                + "\r\nCache-Control: no-cache\r\nConnection: close\r\n"
                + (cors ? "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\n" : "") + "\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
    }

    static String mime(String p) {
        String l = p.toLowerCase();
        if (l.endsWith(".html")) return "text/html; charset=utf-8";
        if (l.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (l.endsWith(".css")) return "text/css; charset=utf-8";
        if (l.endsWith(".woff2")) return "font/woff2";
        if (l.endsWith(".png")) return "image/png";
        if (l.endsWith(".json")) return "application/json; charset=utf-8";
        if (l.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    private static void closeQuietly(Socket s) {
        try { if (s != null) s.close(); } catch (IOException ignored) { }
    }
}
