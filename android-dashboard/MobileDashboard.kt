package com.txid.verifier

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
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
private suspend fun accountPost(path: String, payload: JSONObject, email: String = "", key: String = ""): JSONObject =
    withContext(Dispatchers.IO) {
        val c = URL(PAY_SERVER + path).openConnection() as HttpsURLConnection
        try {
            c.instanceFollowRedirects = false
            c.connectTimeout = 15000
            c.readTimeout = 20000
            c.requestMethod = "POST"
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            if (key.isNotEmpty()) {
                c.setRequestProperty("x-device-key", key)
                c.setRequestProperty("x-login-email", email)
            }
            c.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val code = c.responseCode
            if (code !in 200..299) throw DashboardException(code)
            val data = JSONObject(c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() })
            if (!data.optBoolean("ok")) throw DashboardException(503)
            data
        } finally { c.disconnect() }
    }
private fun newAccountKey(): String {
    val bytes = ByteArray(32)
    java.security.SecureRandom().nextBytes(bytes)
    return "t1_" + bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
}
private fun isAccountKey(s: String) = Regex("^t1_[0-9a-f]{64}$").matches(s)
private fun accountError(ex: Exception) = when ((ex as? DashboardException)?.code) {
    401, 403 -> "Invalid email or account key."
    409 -> "Report already reviewed or data conflicts."
    422 -> "Check the entered details."
    429 -> "Registration limit reached."
    404 -> "Registration API not deployed on server yet."
    503 -> "Account service unavailable. Check server deployment."
    else -> if (ex is DashboardException) "Server returned HTTP " + ex.code else "Network connection failed. Check internet and retry."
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
    var register by remember { mutableStateOf(false) }
    var issuedKey by remember { mutableStateOf("") }
    var botKey by remember { mutableStateOf("") }
    var panel by remember { mutableStateOf("dashboard") }
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    val prefs = remember { Prefs(activity) }
    var email by remember { mutableStateOf("") }
    var key by remember { mutableStateOf("") }
    var showKey by remember { mutableStateOf(false) }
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
        loginKey = ""; loginEmail = ""; key = ""; issuedKey = ""; botKey = ""; panel = "dashboard"; register = false; data = null; error = ""; range = "today"; query = ""; appliedQuery = ""; page = 0
    }
    fun load(e: String, k: String, nextRange: String, q: String, nextPage: Int, login: Boolean = false) {
        if (busy) return
        busy = true; error = ""
        scope.launch {
            try {
                val result = fetchDashboard(e, k, nextRange, q, nextPage)
                if (login) {
                    val upload = result.optString("upload_key")
                    if (result.optString("account_type") != "personal_account" || !Regex("^u1_[0-9a-f]{64}$").matches(upload)) throw DashboardException(403)
                    if (prefs.deviceKey.isNotEmpty() && prefs.deviceKey != upload) { error = "This installation is linked to another account. Use its existing key; pending SMS must not be reassigned."; return@launch }
                    prefs.apply { serverUrl = PAY_SERVER; deviceKey = upload }
                    loginEmail = e; loginKey = k; key = ""
                    SyncWorker.enqueue(activity)
                }
                range = nextRange; appliedQuery = q; page = nextPage; data = result
            } catch (ex: kotlinx.coroutines.CancellationException) {
                throw ex
            } catch (ex: Exception) {
                if (ex is DashboardException && ex.code in listOf(401,403)) {
                    signOut()
                    error = "Access denied. Check your registered email and Account Device Key."
                } else {
                    error = accountError(ex)
                }
            } finally { busy = false }
        }
    }
    fun createAccount() {
        if (busy || prefs.deviceKey.isNotEmpty()) return
        val e = email.trim().lowercase(Locale.ROOT)
        val k = if (isAccountKey(issuedKey)) issuedKey else newAccountKey()
        issuedKey = k
        busy = true; error = ""
        scope.launch {
            try {
                accountPost("/api/self/signup", JSONObject().put("email", e).put("key", k))
                val result = fetchDashboard(e, k, "today", "", 0)
                val upload = result.optString("upload_key")
                if (!Regex("^u1_[0-9a-f]{64}$").matches(upload)) throw DashboardException(503)
                prefs.apply { serverUrl = PAY_SERVER; deviceKey = upload }
                loginEmail = e; loginKey = k; key = ""; data = result; register = false
                SyncWorker.enqueue(activity)
            } catch (ex: kotlinx.coroutines.CancellationException) { throw ex }
            catch (ex: Exception) { error = accountError(ex) }
            finally { busy = false }
        }
    }
    fun updateAccount(path: String, payload: JSONObject) {
        if (busy || !signedIn) return
        busy = true; error = ""
        scope.launch {
            try {
                val result = accountPost(path, payload, loginEmail, loginKey)
                if (path == "/api/self/bot/settings") botKey = result.optString("bot_key")
                data = fetchDashboard(loginEmail, loginKey, range, appliedQuery, page)
            } catch (ex: kotlinx.coroutines.CancellationException) { throw ex }
            catch (ex: Exception) { error = accountError(ex); if (ex is DashboardException && ex.code in listOf(401,403)) { signOut(); error = accountError(ex) } }
            finally { busy = false }
        }
    }
    BackHandler(enabled = (smsSetup || panel != "dashboard") && !busy) { smsSetup = false; panel = "dashboard" }
    MaterialTheme(colorScheme = lightColorScheme(primary = Color(0xFFB95412), background = Color(0xFFF6F7F9), surface = Color.White)) {
        if (smsSetup) {
            Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).verticalScroll(rememberScrollState()).padding(12.dp)) {
                TextButton(onClick = { smsSetup = false }) { Text("‹ Back to BazerBD Pay") }
                Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Payment SMS permission", style = MaterialTheme.typography.titleLarge)
                    Text("Enable only on your own payment receiving phone. Do not enable SMS forwarding in both old and new apps.")
                    Text(if (resumeTick >= 0 && androidx.core.content.ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECEIVE_SMS) == android.content.pm.PackageManager.PERMISSION_GRANTED) "SMS permission granted" else "SMS permission not granted")
                    Button(enabled = prefs.deviceKey.startsWith("u1_"), onClick = { activity.requestSmsPermission() }) { Text("Grant SMS permission") }
                    Button(enabled = prefs.deviceKey.startsWith("u1_"), onClick = { SyncWorker.enqueue(activity) }) { Text("Sync pending payment reports") }
                    if (!prefs.deviceKey.startsWith("u1_")) Text("Create an account and sign in first to enable SMS permission.")
                    Text("Sign out closes the dashboard, not the linked SMS receiver. Revoke SMS permission in Android settings to stop capture.")
                }
            }
        } else {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                if (!signedIn) {
                    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        Spacer(Modifier.height(24.dp))
                        Text("BazerBD Pay", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                        Text(if (register) "Create your personal payment account" else "Sign in to your payment dashboard")
                        OutlinedTextField(email, { email = it }, label = { Text("Email address") }, singleLine = true, enabled = !busy, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
                        if (!register) OutlinedTextField(key, { key = it }, label = { Text("Device Key") }, singleLine = true, enabled = !busy, visualTransformation = if (showKey) androidx.compose.ui.text.input.VisualTransformation.None else PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                        if (!register) {
                            Row {
                                TextButton(enabled = !busy, onClick = { key = clipboard.getText()?.text?.trim().orEmpty() }) { Text("Paste key") }
                                TextButton(enabled = !busy, onClick = { showKey = !showKey }) { Text(if (showKey) "Hide key" else "Show key") }
                            }
                            if (key.isNotBlank() && !isAccountKey(key.trim())) Text("Use the full Account Device Key starting t1_ (67 characters).", color = MaterialTheme.colorScheme.error)
                        }
                        Button(enabled = !busy && email.isNotBlank() && (if (register) prefs.deviceKey.isEmpty() else isAccountKey(key.trim())), onClick = {
                            if (register) createAccount() else load(email.trim().lowercase(Locale.ROOT), key.trim(), "today", "", 0, true)
                        }, modifier = Modifier.fillMaxWidth()) { Text(if (busy) "Connecting..." else if (register) "Create account" else "Sign in") }
                        if (prefs.deviceKey.isEmpty()) TextButton(enabled = !busy, onClick = { register = !register; error = "" }) { Text(if (register) "Already have an account? Sign in" else "New user? Create account") }
                        if (register && issuedKey.isNotEmpty()) {
                            Text("Save the generated key privately. If connection fails, retry with this same key.")
                            TextButton(onClick = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(issuedKey)) }) { Text("Copy generated Account Device Key") }
                        }
                        if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
                        Text("Email ownership is not verified. Your generated Account Device Key is the login secret, not your email password. Keep it safe; email recovery is not available.")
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
                            Row {
                                TextButton(enabled = !busy, onClick = { panel = "dashboard" }) { Text("Dashboard") }
                                TextButton(enabled = !busy, onClick = { panel = "payments" }) { Text("Payments") }
                                TextButton(enabled = !busy, onClick = { panel = "bot" }) { Text("Bot API") }
                            }
                            if (issuedKey.isNotEmpty()) {
                                Text("Account created. Save your Account Device Key securely.")
                                TextButton(onClick = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(issuedKey)) }) { Text("Copy Account Device Key") }
                            }
                            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                            if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
                        }
                        if (panel == "payments") {
                            val pm = data?.optJSONArray("methods")
                            val options = (0 until (pm?.length() ?: 0)).mapNotNull { pm?.optJSONObject(it) }
                            items(options, key = { it.optString("method") }) { method ->
                                AccountMethodCard(method, busy) { payload -> updateAccount("/api/self/settings", payload) }
                            }
                        }
                        if (panel == "bot") {
                            item {
                                Card(Modifier.fillMaxWidth()) {
                                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Text("Bot API settings", style = MaterialTheme.typography.titleLarge)
                                        Text(if (data?.optBoolean("bot_enabled") == true) "Enabled" else "Disabled")
                                        Button(enabled = !busy, onClick = { updateAccount("/api/self/bot/settings", JSONObject().put("action","rotate")) }) { Text("Generate / rotate bot API key") }
                                        OutlinedButton(enabled = !busy, onClick = { updateAccount("/api/self/bot/settings", JSONObject().put("action","disable")) }) { Text("Disable bot API") }
                                        if (botKey.isNotEmpty()) {
                                            Text("Copy the new key now. Store it only on your bot server.")
                                            TextButton(onClick = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(botKey)) }) { Text("Copy bot API key") }
                                        }
                                        TextButton(onClick = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(PAY_SERVER + "/api/self/bot/")) }) { Text("Copy bot API URL") }
                                        Text("GET methods; POST claim. Send x-bot-key header. Claim requires order_id, method, txid and amount in BDT. Only owner-reviewed reports can be claimed once. Existing bots need a one-time code integration and idempotent credit ledger.")
                                        Text("No Telegram bot token required here. The API key is not your BotFather token.")
                                    }
                                }
                            }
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
                                    if (row.optString("status") == "pending_review") AccountReview(row, busy) { payload -> updateAccount("/api/self/review", payload) }
                                }
                            }
                        }
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                OutlinedButton(enabled = !busy && page > 0, onClick = { load(loginEmail, loginKey, range, appliedQuery, page-1) }) { Text("Previous") }
                                OutlinedButton(enabled = !busy && data?.optBoolean("has_more") == true, onClick = { load(loginEmail, loginKey, range, appliedQuery, page+1) }) { Text("Next") }
                            }
                            Text("Your own payment dashboard. SMS is not proof of payment. Sign out closes dashboard access; the separately configured SMS uploader remains active.", style = MaterialTheme.typography.bodySmall)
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

@Composable
private fun AccountMethodCard(method: JSONObject, busy: Boolean, save: (JSONObject)->Unit) {
    val id = method.optString("method")
    var number by remember(id, method.optString("account_number")) { mutableStateOf(method.optString("account_number")) }
    var active by remember(id, method.optInt("enabled")) { mutableStateOf(method.optInt("enabled") == 1) }
    var type by remember(id, method.optString("account_type")) { mutableStateOf(method.optString("account_type", "personal")) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(displayMethod(id), style = MaterialTheme.typography.titleLarge)
            Row(verticalAlignment = Alignment.CenterVertically) { Text(if (active) "Active" else "Inactive", modifier = Modifier.weight(1f)); Switch(checked = active, onCheckedChange = { active = it }, enabled = !busy) }
            OutlinedTextField(number, { number = it.take(12) }, label = { Text("Receiving number") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone), singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth())
            Row {
                FilterChip(selected = type == "personal", onClick = { type = "personal" }, enabled = !busy, label = { Text("Personal") })
                Spacer(Modifier.width(6.dp))
                FilterChip(selected = type == "merchant", onClick = { type = "merchant" }, enabled = !busy, label = { Text("Merchant") })
            }
            Button(enabled = !busy, onClick = { save(JSONObject().put("method",id).put("account_number",number.trim()).put("account_type",type).put("enabled",if(active) 1 else 0)) }) { Text("Save changes") }
        }
    }
}

@Composable
private fun AccountReview(row: JSONObject, busy: Boolean, save: (JSONObject)->Unit) {
    var open by remember { mutableStateOf(false) }
    var reference by remember { mutableStateOf("") }
    var checked by remember { mutableStateOf(false) }
    var decision by remember { mutableStateOf("verified") }
    TextButton(enabled = !busy, onClick = { open = !open }) { Text("Review official record") }
    if (open) {
        OutlinedTextField(reference, { reference = it.take(160) }, label = { Text("Official record reference") }, enabled = !busy)
        Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(checked = checked, onCheckedChange = { checked = it }, enabled = !busy); Text("Checked official payment record") }
        Row {
            FilterChip(selected = decision == "verified", onClick = { decision = "verified" }, label = { Text("Verified") }, enabled = !busy)
            Spacer(Modifier.width(6.dp))
            FilterChip(selected = decision == "rejected", onClick = { decision = "rejected" }, label = { Text("Rejected") }, enabled = !busy)
        }
        Button(enabled = !busy && checked && reference.trim().length >= 3, onClick = { save(JSONObject().put("method",row.optString("method")).put("txid",row.optString("txid")).put("reference",reference.trim()).put("confirmed","yes").put("decision",decision)) }) { Text("Save review") }
    }
}
