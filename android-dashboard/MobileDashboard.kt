package com.txid.verifier

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URL
import java.net.URLEncoder
import javax.net.ssl.HttpsURLConnection
import java.util.Locale

private const val PAY_SERVER = "https://txid-verifier.mdenamulhaquemonir10.workers.dev"
private class DashboardException(val code: Int): Exception()
private fun encodeQuery(s: String) = URLEncoder.encode(s, "UTF-8")
private suspend fun fetchDashboard(email: String, key: String, range: String, query: String, page: Int): JSONObject =
    withContext(Dispatchers.IO) {
        val url = URL(PAY_SERVER + "/api/mobile/dashboard?range=" + encodeQuery(range) + "&q=" + encodeQuery(query) + "&page=" + page)
        val c = url.openConnection() as HttpsURLConnection
        try {
            c.instanceFollowRedirects = false
            c.connectTimeout = 15000
            c.readTimeout = 20000
            c.requestMethod = "GET"
            c.setRequestProperty("Accept", "application/json")
            c.setRequestProperty("x-device-key", key)
            c.setRequestProperty("x-login-email", email)
            val code = c.responseCode
            if (code != 200) throw DashboardException(code)
            val data = JSONObject(c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() })
            if (!data.optBoolean("ok")) throw DashboardException(503)
            data
        } finally { c.disconnect() }
    }
private fun money(paisa: Long) = "৳" + String.format(Locale.US, "%,.2f", paisa / 100.0)
private fun displayMethod(method: String) = when(method) {
    "bkash" -> "bKash"; "nagad" -> "Nagad"; "rocket" -> "Rocket"; else -> method
}
private fun displayStatus(s: String) = when(s) {
    "verified" -> "Verified"; "pending_review" -> "Pending review"; "rejected" -> "Rejected"; else -> s
}
private fun reportTime(raw: String): String = try {
    val parser = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
    val output = java.text.SimpleDateFormat("dd MMM yyyy, hh:mm a", Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("Asia/Dhaka") }
    parser.parse(raw)?.let { output.format(it) } ?: raw
} catch (_: Exception) { raw }

@Composable
internal fun MobileDashboardRoot(activity: MainActivity, resumeTick: Int) {
    var smsSetup by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }
    var key by remember { mutableStateOf("") }
    var loginEmail by remember { mutableStateOf("") }
    var loginKey by remember { mutableStateOf("") }
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var range by remember { mutableStateOf("today") }
    var query by remember { mutableStateOf("") }
    var appliedQuery by remember { mutableStateOf("") }
    var page by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val signedIn = loginKey.isNotEmpty()
    fun signOut() {
        loginKey = ""; loginEmail = ""; key = ""; data = null; error = ""; range = "today"; query = ""; appliedQuery = ""; page = 0
    }
    fun load(e: String, k: String, nextRange: String, q: String, nextPage: Int, login: Boolean = false) {
        if (busy) return
        busy = true; error = ""
        scope.launch {
            try {
                val result = fetchDashboard(e, k, nextRange, q, nextPage)
                if (login) {
                    // Save the existing SMS uploader configuration only after server authorization.
                    Prefs(activity).apply { serverUrl = PAY_SERVER; deviceKey = k }
                    loginEmail = e; loginKey = k; key = ""
                    SyncWorker.enqueue(activity)
                }
                range = nextRange; appliedQuery = q; page = nextPage; data = result
            } catch (ex: kotlinx.coroutines.CancellationException) {
                throw ex
            } catch (ex: Exception) {
                if (ex is DashboardException && ex.code in listOf(401,403)) {
                    signOut()
                    error = "Access denied. Check your Device Key and ask the admin to save your mobile dashboard email."
                } else {
                    error = if (ex is DashboardException && ex.code == 422) "Check the email or filter."
                    else "Connection failed. Check internet and server deployment, then retry."
                }
            } finally { busy = false }
        }
    }
    BackHandler(enabled = smsSetup && !busy) { smsSetup = false }
    MaterialTheme(colorScheme = lightColorScheme(primary = Color(0xFFB95412), background = Color(0xFFF6F7F9), surface = Color.White)) {
        if (smsSetup) {
            Column(Modifier.fillMaxSize()) {
                TextButton(onClick = { smsSetup = false }) { Text("‹ Back to BazerBD Pay") }
                Box(Modifier.weight(1f)) { AppRoot(activity, resumeTick) }
            }
        } else {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                if (!signedIn) {
                    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        Spacer(Modifier.height(24.dp))
                        Text("BazerBD Pay", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                        Text("Sign in to your payment dashboard")
                        OutlinedTextField(email, { email = it }, label = { Text("Authorized email") }, singleLine = true, enabled = !busy, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(key, { key = it }, label = { Text("Device Key") }, singleLine = true, enabled = !busy, visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                        Button(enabled = !busy && email.isNotBlank() && key.trim().length >= 32, onClick = {
                            load(email.trim().lowercase(Locale.ROOT), key.trim(), "today", "", 0, true)
                        }, modifier = Modifier.fillMaxWidth()) { Text(if (busy) "Connecting..." else "Sign in") }
                        if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
                        Text("Use the email approved under Manage Devices on the website. Never enter your email account password.")
                        TextButton(enabled = !busy, onClick = { smsSetup = true }) { Text("SMS & device settings") }
                        Text("Server: " + PAY_SERVER, style = MaterialTheme.typography.bodySmall)
                    }
                } else {
                    val totals = data?.optJSONObject("totals") ?: JSONObject()
                    val arr = data?.optJSONArray("payments")
                    val rows = (0 until (arr?.length() ?: 0)).mapNotNull { arr?.optJSONObject(it) }
                    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(vertical = 16.dp)) {
                        item {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("BazerBD Pay", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
                                TextButton(enabled = !busy, onClick = { signOut() }) { Text("Sign out") }
                            }
                            Text(loginEmail, style = MaterialTheme.typography.bodySmall)
                            Row {
                                TextButton(enabled = !busy, onClick = { load(loginEmail, loginKey, range, appliedQuery, page) }) { Text("Refresh") }
                                TextButton(enabled = !busy, onClick = { smsSetup = true }) { Text("SMS settings") }
                            }
                            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                            if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
                        }
                        item {
                            PaymentMetric("Verified payment volume", money(totals.optLong("volume")), "Confirmed payment records", Color(0xFF8850BF))
                        }
                        item { PaymentMetric("Successful TXN", totals.optLong("verified").toString(), "Verified transactions", Color(0xFF159475)) }
                        item { PaymentMetric("Pending review", totals.optLong("pending").toString(), "Awaiting independent review", Color(0xFFE18021)) }
                        item { PaymentMetric("SMS reports", totals.optLong("total").toString(), "Received reports", Color(0xFF1697BB)) }
                        item {
                            Text("Transactions", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                                listOf("today" to "Today", "7d" to "7 days", "30d" to "30 days", "all" to "All").forEach { (id, label) ->
                                    FilterChip(selected = range == id, onClick = { load(loginEmail, loginKey, id, query.trim(), 0) }, enabled = !busy, label = { Text(label, style = MaterialTheme.typography.labelSmall) })
                                }
                            }
                            OutlinedTextField(query, { query = it.take(64) }, singleLine = true, enabled = !busy, label = { Text("Search Transaction ID") }, modifier = Modifier.fillMaxWidth())
                            TextButton(enabled = !busy, onClick = { load(loginEmail, loginKey, range, query.trim(), 0) }) { Text("Search / Apply") }
                            Text("Bangladesh time (UTC+6) • page " + (page+1), style = MaterialTheme.typography.bodySmall)
                        }
                        if (rows.isEmpty()) item { Text("No matching payment reports") }
                        items(rows, key = { it.optString("method") + ":" + it.optString("txid") }) { row ->
                            Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(displayMethod(row.optString("method")), fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                                        Text(money(row.optLong("amount_paisa")), fontWeight = FontWeight.Bold)
                                    }
                                    Text("TXID: " + row.optString("txid"))
                                    Text(displayStatus(row.optString("status")), color = if(row.optString("status")=="verified") Color(0xFF08714B) else Color(0xFF94520C))
                                    Text(reportTime(row.optString("reported_at")), style = MaterialTheme.typography.bodySmall)
                                }
                            }
                        }
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                OutlinedButton(enabled = !busy && page > 0, onClick = { load(loginEmail, loginKey, range, appliedQuery, page-1) }) { Text("Previous") }
                                OutlinedButton(enabled = !busy && data?.optBoolean("has_more") == true, onClick = { load(loginEmail, loginKey, range, appliedQuery, page+1) }) { Text("Next") }
                            }
                            Text("Read-only dashboard. SMS is not proof of payment. Sign out closes dashboard access; the separately configured SMS uploader remains active.", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PaymentMetric(label: String, amount: String, detail: String, color: Color) {
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(label.uppercase(Locale.ROOT), style = MaterialTheme.typography.labelMedium, color = color)
            Text(amount, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            Text(detail, style = MaterialTheme.typography.bodySmall)
        }
    }
}
