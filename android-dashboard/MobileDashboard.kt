package com.txid.verifier

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Brush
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
import androidx.compose.ui.unit.sp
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
private suspend fun fetchDashboard(email: String, key: String, range: String, query: String, page: Int, includeKeys: Boolean = false): JSONObject =
    withContext(Dispatchers.IO) {
        val url = URL(PAY_SERVER + "/api/mobile/dashboard?range=" + encodeQuery(range) + "&q=" + encodeQuery(query) + "&page=" + page + if (includeKeys) "&keys=1" else "")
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
private fun isAccountKey(s: String) = Regex("^(t1_[0-9a-f]{64}|d1_[0-9a-f]{32})$").matches(s)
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
    var panel by remember { mutableStateOf("dashboard") }
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    val prefs = remember { Prefs(activity) }
    val saved = remember { activity.getSharedPreferences("gateway_login", android.content.Context.MODE_PRIVATE) }
    var email by remember { mutableStateOf(saved.getString("email", "") ?: "") }
    var key by remember { mutableStateOf("") }
    var rememberEmail by remember { mutableStateOf(saved.contains("email")) }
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
    var gatewayLinked by remember { mutableStateOf(false) }
    var smsGranted by remember { mutableStateOf(androidx.core.content.ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECEIVE_SMS) == android.content.pm.PackageManager.PERMISSION_GRANTED) }
    val smsPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> smsGranted = granted }
    LaunchedEffect(resumeTick) { smsGranted = androidx.core.content.ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECEIVE_SMS) == android.content.pm.PackageManager.PERMISSION_GRANTED }
    val scope = rememberCoroutineScope()
    var syncTick by remember { mutableStateOf(0) }
    val signedIn = loginKey.isNotEmpty()
    fun signOut() {
        gatewayLinked = false
        loginKey = ""; loginEmail = ""; key = ""; issuedKey = ""; panel = "dashboard"; register = false; data = null; error = ""; range = "today"; query = ""; appliedQuery = ""; page = 0
    }
    fun load(e: String, k: String, nextRange: String, q: String, nextPage: Int, login: Boolean = false) {
        if (busy) return
        busy = true; error = ""
        scope.launch {
            try {
                val result = fetchDashboard(e, k, nextRange, q, nextPage, panel == "bot" || panel == "profile")
                if (login) {
                    val upload = result.optString("upload_key")
                    if (result.optString("account_type") != "personal_account" || !Regex("^u1_[0-9a-f]{64}$").matches(upload)) throw DashboardException(403)
                    val accountId = result.optString("account_id")
                    val previousId = saved.getString("bound_account", "") ?: ""
                    // Dashboard authentication is independent of the local report queue.
                    // Never move a queue to an account whose identity cannot be established.
                    gatewayLinked = accountId.isNotBlank() && (prefs.deviceKey == upload ||
                        (previousId == accountId) ||
                        (prefs.deviceKey.isEmpty() && previousId.isEmpty()))
                    if (gatewayLinked) {
                        prefs.apply { serverUrl = PAY_SERVER; deviceKey = upload }
                        saved.edit().putString("bound_account", accountId).apply()
                    }
                    saved.edit().apply {
                        if (rememberEmail) putString("email", e) else remove("email")
                    }.apply()
                    loginEmail = e; loginKey = k; key = ""
                    if (gatewayLinked) SyncWorker.enqueue(activity)
                }
                range = nextRange; appliedQuery = q; page = nextPage; data = result
            } catch (ex: kotlinx.coroutines.CancellationException) {
                throw ex
            } catch (ex: Exception) {
                if (ex is DashboardException && ex.code in listOf(401,403)) {
                    signOut()
                    error = "Access denied. Check your registered email and Device Authorization Key."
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
                accountPost(path, payload, loginEmail, loginKey)
                data = fetchDashboard(loginEmail, loginKey, range, appliedQuery, page, panel == "bot" || panel == "profile")
            } catch (ex: kotlinx.coroutines.CancellationException) { throw ex }
            catch (ex: Exception) { error = accountError(ex); if (ex is DashboardException && ex.code in listOf(401,403)) { signOut(); error = accountError(ex) } }
            finally { busy = false }
        }
    }
    BackHandler(enabled = (smsSetup || panel != "dashboard") && !busy) { smsSetup = false; panel = "dashboard" }
    MaterialTheme(colorScheme = lightColorScheme(primary = Color(0xFF1675C1), secondary = Color(0xFF078B9D), background = Color(0xFFF4F7FB), surface = Color.White, onSurface = Color(0xFF172B42), onBackground = Color(0xFF172B42)), typography = Typography(bodyLarge = androidx.compose.ui.text.TextStyle(fontSize = 15.sp, lineHeight = 22.sp), bodyMedium = androidx.compose.ui.text.TextStyle(fontSize = 13.sp, lineHeight = 19.sp), bodySmall = androidx.compose.ui.text.TextStyle(fontSize = 12.sp, lineHeight = 17.sp), titleLarge = androidx.compose.ui.text.TextStyle(fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold), titleMedium = androidx.compose.ui.text.TextStyle(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold))) {
        if (smsSetup) {
            Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).verticalScroll(rememberScrollState()).padding(12.dp)) {
                TextButton(onClick = { smsSetup = false }) { Text("‹ Back to skpay") }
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
                    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0xFFF7FAFD), Color(0xFFDBEEF8), Color(0xFFB7DCEB))))) {
                        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp, vertical = 26.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Spacer(Modifier.height(24.dp))
                            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Box(Modifier.size(72.dp).background(Brush.verticalGradient(listOf(Color(0xFF0E99D1), Color(0xFF14529F))), RoundedCornerShape(23.dp)), contentAlignment = Alignment.Center) {
                                    Text("৳", color = Color.White, style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
                                }
                                Text("skpay", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                                Text("Device Authentication & Listener", style = MaterialTheme.typography.bodyMedium, color = Color(0xFF526D85))
                            }
                            Spacer(Modifier.height(20.dp))
                            Text("Account Email", fontWeight = FontWeight.Bold, color = Color(0xFF526D85), style = MaterialTheme.typography.labelLarge)
                            OutlinedTextField(email, { email = it }, placeholder = { Text("you@gmail.com") }, leadingIcon = { Text("✉", color = Color(0xFF526D85)) }, singleLine = true, enabled = !busy, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), colors = OutlinedTextFieldDefaults.colors(focusedContainerColor = Color.White, unfocusedContainerColor = Color.White, unfocusedBorderColor = Color(0xFFDDE7EF)))
                            Text("Device Authorization Key", fontWeight = FontWeight.Bold, color = Color(0xFF526D85), style = MaterialTheme.typography.labelLarge)
                            OutlinedTextField(key, { key = it }, placeholder = { Text("Enter device key") }, leadingIcon = { Text("◆", color = Color(0xFF526D85)) }, trailingIcon = { TextButton(onClick = { showKey = !showKey }) { Text(if (showKey) "Hide" else "Show") } }, singleLine = true, enabled = !busy, visualTransformation = if (showKey) androidx.compose.ui.text.input.VisualTransformation.None else PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), colors = OutlinedTextFieldDefaults.colors(focusedContainerColor = Color.White, unfocusedContainerColor = Color.White, unfocusedBorderColor = Color(0xFFDDE7EF)))
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(checked = rememberEmail, onCheckedChange = { rememberEmail = it; if (!it) saved.edit().remove("email").apply() })
                                Text("Remember email", modifier = Modifier.weight(1f), color = Color(0xFF526D85))
                                TextButton(enabled = !busy, onClick = { key = clipboard.getText()?.text?.trim().orEmpty() }) { Text("Paste key") }
                            }
                            Button(enabled = !busy && email.isNotBlank() && key.isNotBlank(), onClick = {
                                if (!isAccountKey(key.trim())) error = "Enter the complete Device Authorization Key from your website Profile."
                                else load(email.trim().lowercase(Locale.ROOT), key.trim(), "today", "", 0, true)
                            }, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(14.dp)) { Text(if (busy) "Connecting..." else "SIGN IN", fontWeight = FontWeight.Bold) }
                            if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            Text("Use the device key from your website Profile, not your website or Gmail password.", style = MaterialTheme.typography.bodySmall, color = Color(0xFF526D85))
                        }
                    }
                } else {
                    val totals = data?.optJSONObject("totals") ?: JSONObject()
                    val arr = data?.optJSONArray("payments")
                    val rows = (0 until (arr?.length() ?: 0)).mapNotNull { arr?.optJSONObject(it) }
                    Column(Modifier.fillMaxSize()) {
                        Surface(color = Color.White, shadowElevation = 2.dp) {
                            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.size(36.dp).background(Color(0xFF1675C1), RoundedCornerShape(11.dp)), contentAlignment = Alignment.Center) { Text("৳", color = Color.White, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold) }
                                Spacer(Modifier.width(10.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(when(panel) { "gateway" -> "Gateway"; "analytics" -> "Analytics"; "profile", "payments", "bot" -> "Account"; else -> "skpay" }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                                    Text(when(panel) { "gateway" -> "SMS Gateway"; "analytics" -> "Payment activity"; "profile", "payments", "bot" -> "My account"; else -> "Payment management" }, color = Color(0xFF64788B), style = MaterialTheme.typography.labelSmall)
                                }
                                TextButton(enabled = !busy, onClick = { load(loginEmail, loginKey, range, appliedQuery, page) }) { Text("Refresh") }
                            }
                        }
                        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                        if (!gatewayLinked) Text("Signed in. This phone has an older gateway binding. SMS sync for this account is unavailable until the previous binding is safely resolved. Existing reports are preserved.", color = Color(0xFF9A6210), style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(12.dp))
                        if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(12.dp))
                        androidx.compose.runtime.key(panel) {
                        LazyColumn(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(vertical = 12.dp)) {
                            if (panel == "dashboard") {
                                if (!smsGranted || !gatewayLinked) item {
                                    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color(0xFFFFF5E2)), shape = RoundedCornerShape(12.dp)) {
                                        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Column(Modifier.weight(1f)) {
                                                Text(if (!gatewayLinked) "Gateway not linked" else "SMS permission required", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodyMedium)
                                                Text("Check your gateway settings", style = MaterialTheme.typography.bodySmall)
                                            }
                                            TextButton(onClick = { panel = "gateway" }) { Text("OPEN") }
                                        }
                                    }
                                }
                                item {
                                    Card(colors = CardDefaults.cardColors(containerColor = Color(0xFFE1F1FF)), modifier = Modifier.fillMaxWidth()) {
                                        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Column(Modifier.weight(1f)) {
                                                Text("Welcome to skpay", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                                                Text("Your bKash, Nagad and Rocket payment reports", style = MaterialTheme.typography.bodySmall)
                                            }
                                            Text("৳", color = Color(0xFF1675C1), style = MaterialTheme.typography.displaySmall)
                                        }
                                    }
                                }
                            }
                            if (panel == "gateway") {
                                item {
                                    val granted = smsGranted
                                    val lastContact = data?.optJSONObject("device")?.optString("last_seen").orEmpty()
                                    val localContact = prefs.lastContactAt
                                    val localText = if (localContact > 0) java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date(localContact)) else ""
                                    val shownContact = if (lastContact.isNotBlank() && lastContact != "null") lastContact else localText
                                    val contactRecorded = shownContact.isNotBlank()
                                    var counts by remember { mutableStateOf(listOf(0, 0, 0)) }
                                    var lastErr by remember { mutableStateOf("") }
                                    LaunchedEffect(syncTick, data) {
                                        withContext(Dispatchers.IO) {
                                            val d = AppDb.get(activity).dao()
                                            counts = listOf(d.pendingNow(), d.failedNow(), d.sentNow())
                                            lastErr = d.lastErrorNow().orEmpty()
                                        }
                                    }
                                    val syncMsg = prefs.lastContactMsg
                                    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(16.dp)) {
                                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                            Text("Gateway status", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                            CompactStatus("Account binding", if (gatewayLinked) "Linked" else "Older binding", gatewayLinked)
                                            HorizontalDivider(color = Color(0xFFEAF0F5))
                                            CompactStatus("SMS permission", if (granted) "Allowed" else "Required", granted)
                                            HorizontalDivider(color = Color(0xFFEAF0F5))
                                            CompactStatus("Dashboard API", if (data?.optBoolean("ok") == true) "Connected" else "Unconfirmed", data?.optBoolean("ok") == true)
                                            HorizontalDivider(color = Color(0xFFEAF0F5))
                                            Text("Last gateway contact", style = MaterialTheme.typography.labelMedium, color = Color(0xFF64748B))
                                            Text(if (contactRecorded) shownContact + " UTC" else "Not recorded", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                                            HorizontalDivider(color = Color(0xFFEAF0F5))
                                            CompactStatus("Server connection", if (syncMsg == "OK") "OK" else if (syncMsg.isBlank()) "Not tested yet" else "Failed", syncMsg == "OK")
                                            if (syncMsg.isNotBlank() && syncMsg != "OK") Text(syncMsg, style = MaterialTheme.typography.bodySmall, color = Color(0xFFB3261E))
                                            HorizontalDivider(color = Color(0xFFEAF0F5))
                                            Text("Phone queue: ${counts[0]} waiting · ${counts[2]} delivered · ${counts[1]} failed", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                                            if (lastErr.isNotBlank()) Text("Last error: $lastErr", style = MaterialTheme.typography.bodySmall, color = Color(0xFFB3261E))
                                            if (!granted) Button(enabled = !busy && gatewayLinked, onClick = { smsPermissionLauncher.launch(android.Manifest.permission.RECEIVE_SMS) }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp)) { Text("Grant SMS permission") }
                                            OutlinedButton(onClick = { activity.startActivity(android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + activity.packageName))) }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp)) { Text("App permissions") }
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                OutlinedButton(enabled = !busy, onClick = { load(loginEmail, loginKey, range, appliedQuery, page) }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp)) { Text("Refresh") }
                                                Button(enabled = !busy && granted && gatewayLinked, onClick = {
                                                    SyncWorker.enqueue(activity)
                                                    scope.launch {
                                                        val r = withContext(Dispatchers.IO) { Api.heartbeat(prefs) }
                                                        prefs.lastContactMsg = if (r.first) "OK" else r.second
                                                        if (r.first) prefs.lastContactAt = System.currentTimeMillis()
                                                        kotlinx.coroutines.delay(1500)
                                                        syncTick++
                                                    }
                                                }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp)) { Text("Request sync") }
                                            }
                                            Text("Use only on your own receiving phone. Contact time is stamped by the server when this phone reaches it.", style = MaterialTheme.typography.bodySmall, color = Color(0xFF64748B))
                                        }
                                    }
                                }
                                item {
                                    Text("Recent payment reports", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                    Text("Current dashboard filter", style = MaterialTheme.typography.bodySmall, color = Color(0xFF64748B))
                                }
                                if (rows.isEmpty()) item {
                                    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                                        Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                            Text("No reports yet", fontWeight = FontWeight.Medium)
                                            Text("Payment reports will appear here after sync.", style = MaterialTheme.typography.bodySmall, color = Color(0xFF64748B))
                                        }
                                    }
                                }
                                items(rows.take(5)) { report ->
                                    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                                        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Column(Modifier.weight(1f)) {
                                                Text(displayMethod(report.optString("method")), fontWeight = FontWeight.Bold)
                                                Text(displayStatus(report.optString("status")), style = MaterialTheme.typography.bodySmall)
                                            }
                                            Text(money(report.optLong("amount_paisa")), fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            }
                            if (panel in listOf("profile","payments","bot")) {
                                item {
                                    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                            Text("My account", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                            Text(loginEmail)
                                            Text("Email not verified • Personal account", style = MaterialTheme.typography.bodySmall)
                                            if (issuedKey.isNotEmpty()) Text("Account created. Save your key privately.")
                                            KeyCopyRow(activity, "Device Key", loginKey)
                                            TextButton(onClick = { activity.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(PAY_SERVER + "/account?view=devices"))) }) { Text("Change Device Key on website") }
                                            val currentBotKey = data?.optString("bot_key").orEmpty()
                                            if (currentBotKey.isNotEmpty()) KeyCopyRow(activity, "Bot API Key", currentBotKey)
                                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                                FilterChip(selected = panel == "payments", onClick = { panel = "payments" }, enabled = !busy, label = { Text("Wallets") })
                                                FilterChip(selected = panel == "bot", onClick = { panel = "bot"; load(loginEmail, loginKey, range, appliedQuery, page) }, enabled = !busy, label = { Text("Bot API") })
                                            }
                                            OutlinedButton(enabled = !busy, onClick = { signOut() }, modifier = Modifier.fillMaxWidth()) { Text("Sign out") }
                                        }
                                    }
                                }
                            }
                        if (panel == "payments" || panel == "profile") {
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
                                        Text("Bot API settings", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                        TextButton(onClick = { activity.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(PAY_SERVER + "/account?view=api"))) }) { Text("Change Bot API Key on website") }
                                        Text(if (data?.optBoolean("bot_enabled") == true) "Enabled" else "Disabled")
                                        Button(enabled = !busy, onClick = { updateAccount("/api/self/bot/settings", JSONObject().put("action","create")) }) { Text("Create / enable API key") }
                                        OutlinedButton(enabled = !busy, onClick = { updateAccount("/api/self/bot/settings", JSONObject().put("action","disable")) }) { Text("Disable bot API") }
                                        val currentBotKey = data?.optString("bot_key").orEmpty()
                                        if (currentBotKey.isNotEmpty()) {
                                            KeyCopyRow(activity, "Bot API Key", currentBotKey)
                                        } else if (data?.optBoolean("bot_key_exists") == true) {
                                            Text("Your existing key is unchanged. Restore its saved display in the website Developer API page.")
                                        } else {
                                            Text("No saved Bot API Key yet. Create one here or on the website.")
                                        }
                                        OutlinedButton(enabled = !busy, onClick = { load(loginEmail, loginKey, range, appliedQuery, page) }) { Text("Refresh keys") }
                                        TextButton(onClick = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(PAY_SERVER + "/api/self/bot/")) }) { Text("Copy bot API URL") }
                                        Text("GET methods; POST claim. Send x-bot-key header. Claim requires order_id, method, txid and amount in BDT. Only owner-reviewed reports can be claimed once. Existing bots need a one-time code integration and idempotent credit ledger.")
                                        Text("No Telegram bot token required here. The API key is not your BotFather token.")
                                    }
                                }
                            }
                        }
                        if (panel == "dashboard" || panel == "analytics") {
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Box(Modifier.weight(1f)) { PaymentMetric("Verified volume", money(totals.optLong("volume")), "Confirmed BDT", Color(0xFF1675C1)) }
                                Box(Modifier.weight(1f)) { PaymentMetric("Verified", totals.optLong("verified").toString(), "Transactions", Color(0xFF159475)) }
                            }
                        }
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Box(Modifier.weight(1f)) { PaymentMetric("Pending", totals.optLong("pending").toString(), "Needs review", Color(0xFF8850BF)) }
                                Box(Modifier.weight(1f)) { PaymentMetric("SMS reports", totals.optLong("total").toString(), "Received", Color(0xFFE18021)) }
                            }
                        }
                        item { ReportActivity(totals, range) }
                        item {
                            Text("Transactions", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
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
                            Text("SMS reports are not proof of payment. Review official records before approval.", style = MaterialTheme.typography.bodySmall)
                        }
                        }
                        }
                        }
                        NavigationBar(containerColor = Color.White, tonalElevation = 0.dp) {
                            listOf(Triple("dashboard","⌂","Home"), Triple("gateway","↔","Gateway"), Triple("analytics","▥","Analytics"), Triple("profile","●","Profile")).forEach { (id, glyph, label) ->
                                NavigationBarItem(selected = panel == id || (id == "profile" && panel in listOf("payments","bot")), enabled = !busy, onClick = { panel = id; if (id == "profile") load(loginEmail, loginKey, range, appliedQuery, page) }, icon = { Text(glyph, style = MaterialTheme.typography.titleLarge) }, label = { Text(label, style = MaterialTheme.typography.labelSmall) }, colors = NavigationBarItemDefaults.colors(selectedIconColor = Color(0xFF1675C1), selectedTextColor = Color(0xFF1675C1), indicatorColor = Color(0xFFE2F1FC)))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CompactStatus(label: String, status: String, good: Boolean) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        val color = if (good) Color(0xFF08714B) else Color(0xFF94600A)
        Box(Modifier.background(color.copy(alpha = 0.08f), RoundedCornerShape(6.dp)).padding(horizontal = 8.dp, vertical = 4.dp)) {
            Text(status, color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun PaymentMetric(label: String, amount: String, detail: String, color: Color) {
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = color.copy(alpha = 0.075f)), shape = RoundedCornerShape(14.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = color)
            Text(amount, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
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
            Text(displayMethod(id), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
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

@Composable
private fun ReportActivity(totals: JSONObject, range: String) {
    val verified = totals.optLong("verified").coerceAtLeast(0)
    val pending = totals.optLong("pending").coerceAtLeast(0)
    val total = totals.optLong("total").coerceAtLeast(0)
    val other = (total - verified - pending).coerceAtLeast(0)
    val maximum = maxOf(verified, pending, other, 1L)
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(14.dp)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Payment activity", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text("Status breakdown • " + when(range) { "7d" -> "Last 7 days"; "30d" -> "Last 30 days"; "all" -> "All time"; else -> "Today" }, style = MaterialTheme.typography.bodySmall)
            if (total == 0L) Text("No payment reports yet", style = MaterialTheme.typography.bodySmall)
            listOf(Triple("Verified", verified, Color(0xFF159475)), Triple("Pending", pending, Color(0xFF8850BF)), Triple("Other", other, Color(0xFFB47742))).forEach { (name, count, color) ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(name, Modifier.width(66.dp), style = MaterialTheme.typography.labelMedium)
                    Box(Modifier.weight(1f).height(10.dp).background(Color(0xFFE9EEF4), RoundedCornerShape(6.dp))) {
                        if (count > 0) Box(Modifier.fillMaxWidth((count.toDouble()/maximum).toFloat().coerceIn(0f,1f)).height(10.dp).background(color, RoundedCornerShape(6.dp)))
                    }
                    Text(count.toString(), style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    }
}

@Composable
private fun KeyCopyRow(activity: MainActivity, label: String, value: String) {
    fun copyKey() {
        val clipboard = activity.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
        val clip = android.content.ClipData.newPlainText(label, value)
        if (android.os.Build.VERSION.SDK_INT >= 24) {
            clip.description.extras = android.os.PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        }
        clipboard.setPrimaryClip(clip)
        android.widget.Toast.makeText(activity, "Key copied", android.widget.Toast.LENGTH_SHORT).show()
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
        Row(Modifier.fillMaxWidth().background(Color(0xFFF1F5F9), RoundedCornerShape(10.dp)).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(value, modifier = Modifier.weight(1f).clickable { copyKey() }.padding(4.dp), style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
            TextButton(onClick = { copyKey() }) { Text("Copy") }
        }
    }
}
