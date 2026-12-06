package com.lokesh.cricketlive;

import android.content.Context;

/** Reads the app version without depending on the generated BuildConfig class. */
final class BuildConfigShim {
    private BuildConfigShim() { }

    static String versionName(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }
}
