package com.txid.verifier

import android.content.Context

class Prefs(ctx: Context) {
    private val sp = ctx.applicationContext.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = sp.getString("url", "") ?: ""
        set(v) { sp.edit().putString("url", v.trim().trimEnd('/')).apply() }

    var deviceKey: String
        get() = sp.getString("key", "") ?: ""
        set(v) { sp.edit().putString("key", v.trim()).apply() }

    var lang: String // "bn" | "en"
        get() = sp.getString("lang", "bn") ?: "bn"
        set(v) { sp.edit().putString("lang", v).apply() }

    var theme: String // "system" | "light" | "dark"
        get() = sp.getString("theme", "system") ?: "system"
        set(v) { sp.edit().putString("theme", v).apply() }

    /** Count of bKash/Nagad SMS that were NOT recognised as incoming payments (helps spot format changes). */
    /** Gateway health shown on the dashboard (epoch ms, 0 = never). */
    var lastContactAt: Long
        get() = sp.getLong("contact_at", 0L)
        set(v) { sp.edit().putLong("contact_at", v).apply() }

    /** Result of the last server contact: "OK" or a readable error. */
    var lastContactMsg: String
        get() = sp.getString("contact_msg", "") ?: ""
        set(v) { sp.edit().putString("contact_msg", v).apply() }

    var lastSyncAt: Long
        get() = sp.getLong("sync_at", 0L)
        set(v) { sp.edit().putLong("sync_at", v).apply() }

    /** One-time requeue of reports the old app version wrongly marked FAILED. */
    var retriedFailedV2: Boolean
        get() = sp.getBoolean("retried_failed_v2", false)
        set(v) { sp.edit().putBoolean("retried_failed_v2", v).apply() }

    var ignoredCount: Int
        get() = sp.getInt("ignored", 0)
        set(v) { sp.edit().putInt("ignored", v).apply() }
}
