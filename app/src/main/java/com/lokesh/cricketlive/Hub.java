package com.lokesh.cricketlive;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.IOException;

/** App-wide holder for the local overlay server and the online relay. */
public final class Hub {
    public static final int PORT = 8080;
    private static Hub instance;

    public final LiveServer server;
    public final RelayPublisher relay = new RelayPublisher();

    private Hub(Context ctx) {
        final AssetManager am = ctx.getApplicationContext().getAssets();
        server = new LiveServer(PORT, path -> {
            try { return am.open(path); } catch (IOException e) { return null; }
        });
    }

    public static synchronized Hub get(Context ctx) {
        if (instance == null) instance = new Hub(ctx);
        return instance;
    }

    public synchronized void ensureServer() {
        if (server.isRunning()) return;
        try { server.start(); } catch (IOException e) { android.util.Log.e("CricketLive", "server start failed", e); }
    }
}
