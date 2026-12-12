package com.txid.verifier

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

sealed interface SendResult {
    data object Ok : SendResult
    data class Retry(val msg: String) : SendResult   // keep PENDING, try again later
    data class Fatal(val msg: String) : SendResult   // mark FAILED (server rejected it)
}

object Api {
    private fun conn(url: String, method: String, key: String?): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15_000
            readTimeout = 20_000
            setRequestProperty("Content-Type", "application/json")
            if (key != null) setRequestProperty("x-device-key", key)
        }

    private fun readBody(c: HttpURLConnection, code: Int): String =
        (if (code in 200..299) c.inputStream else c.errorStream)
            ?.bufferedReader()?.use { it.readText() }.orEmpty()

    fun sendSms(prefs: Prefs, p: PaymentEntity): SendResult {
        if (prefs.serverUrl.isBlank() || prefs.deviceKey.isBlank()) return SendResult.Retry("not configured")
        return try {
            val ts = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
                .apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(p.receivedAt))
            // Server contract (cloudflare/accounts.js sms()): method, txid, amount (BDT, max 2 decimals).
            val payload = JSONObject()
                .put("method", p.method)
                .put("txid", p.txid)
                .put("amount", String.format(Locale.US, "%.2f", p.amount))
                .put("sender", p.address)
                .put("received_at", ts)
                .toString()
            val c = conn("${prefs.serverUrl}/api/sms", "POST", prefs.deviceKey)
            c.doOutput = true
            c.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            val code = c.responseCode
            val text = readBody(c, code)
            c.disconnect()
            when {
                code in 200..299 -> {
                    val ok = runCatching { JSONObject(text).optBoolean("ok") }.getOrDefault(false)
                    if (ok) SendResult.Ok else SendResult.Retry("bad response")
                }
                code == 401 || code == 403 -> SendResult.Retry("HTTP $code: device key rejected")
                // Only a definite conflict (same TXID with another amount) is final.
                code == 409 -> SendResult.Fatal("HTTP 409: ${serverError(text)}")
                // Everything else (422/400/404/408/429/5xx) stays PENDING and is retried.
                else -> SendResult.Retry("HTTP $code: ${serverError(text)}")
            }
        } catch (e: IOException) {
            SendResult.Retry(e.message ?: "network error")
        } catch (e: Exception) {
            SendResult.Retry(e.message ?: "error")
        }
    }

    private fun serverError(text: String): String =
        runCatching { JSONObject(text).optString("error") }.getOrDefault("").ifBlank { "server error" }

    /**
     * Gateway heartbeat: GET /health with the upload key. The server stamps last_seen on success,
     * which is what the dashboard and the bot report as "Last gateway contact".
     */
    fun heartbeat(prefs: Prefs): Pair<Boolean, String> {
        if (prefs.serverUrl.isBlank() || prefs.deviceKey.isBlank()) return false to "Gateway not linked"
        return try {
            val c = conn("${prefs.serverUrl}/health", "GET", prefs.deviceKey)
            val code = c.responseCode
            val text = readBody(c, code)
            c.disconnect()
            when {
                code in 200..299 && runCatching { JSONObject(text).optBoolean("ok") }.getOrDefault(false) -> true to "OK"
                code == 401 || code == 403 -> false to "Device key rejected by server (HTTP $code)"
                else -> false to "Server answered HTTP $code"
            }
        } catch (e: IOException) {
            false to "No connection to server: ${e.message ?: "network error"}"
        } catch (e: Exception) {
            false to (e.message ?: "error")
        }
    }

    /** Returns (ok, message). Checks that the server answers AND that the device key is accepted. */
    fun test(prefs: Prefs): Pair<Boolean, String> {
        if (prefs.serverUrl.isBlank()) return false to "Server URL is empty"
        return try {
            val h = conn("${prefs.serverUrl}/health", "GET", null)
            val hc = h.responseCode
            h.disconnect()
            if (hc != 200) return false to "Server answered HTTP $hc"
            // empty body + valid key -> 400 "body required"; wrong key -> 401
            val c = conn("${prefs.serverUrl}/api/sms", "POST", prefs.deviceKey)
            c.doOutput = true
            c.outputStream.use { it.write("{}".toByteArray()) }
            val code = c.responseCode
            c.disconnect()
            when (code) {
                400, 422 -> true to "OK: server reachable, device key accepted"
                401 -> false to "Server reachable, but the device key is wrong"
                else -> false to "Unexpected answer HTTP $code"
            }
        } catch (e: Exception) {
            false to (e.message ?: "connection failed")
        }
    }
}
