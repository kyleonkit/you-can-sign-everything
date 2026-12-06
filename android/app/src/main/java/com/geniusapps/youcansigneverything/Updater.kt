package com.geniusapps.youcansigneverything

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import kotlin.concurrent.thread

/**
 * Self-update from GitHub Releases (kyleonkit/you-can-sign-everything): the same releases as the
 * desktop app; the Android build is the release's .apk asset. Checks on start and when the app comes
 * back after 30+ minutes, downloads in the background, installs when the user taps Install update.
 */
class Updater(private val act: MainActivity) {
    private val api = "https://api.github.com/repos/kyleonkit/you-can-sign-everything/releases/latest"
    private var state = JSONObject().put("status", "idle")
    private var lastCheck = 0L
    @Volatile private var busy = false
    private val dir get() = File(act.cacheDir, "updates").apply { mkdirs() }
    private val apk get() = File(dir, "YouCanSignEverything.apk")
    private val logFile get() = File(act.filesDir, "update.log")

    fun stateJson(): String = synchronized(this) { state.toString() }

    private fun set(vararg kv: Pair<String, Any?>) {
        val s = synchronized(this) {
            for ((k, v) in kv) state.put(k, v ?: JSONObject.NULL)
            state.toString()
        }
        act.emit("update-status", s)
    }

    private fun log(msg: String) = runCatching { logFile.appendText("${Instant.now()} $msg\n") }

    fun logTail(): String = runCatching { logFile.readLines().takeLast(40).joinToString("\n") }.getOrNull()
        ?.ifBlank { null } ?: "Nothing logged yet."

    fun checkOnStart() { lastCheck = System.currentTimeMillis(); thread { check(null) } }

    fun checkIfStale() {
        if (lastCheck != 0L && System.currentTimeMillis() - lastCheck > 30 * 60 * 1000) checkOnStart()
    }

    /** Settings → Check for updates / Force update now: replies {ok, latest, available} or {ok:false, error}. */
    fun manualCheck(done: (String) -> Unit) {
        lastCheck = System.currentTimeMillis()
        thread { check(done) }
    }

    private fun newer(a: String, b: String): Boolean {
        val x = a.split(".").map { it.toIntOrNull() ?: 0 }
        val y = b.split(".").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = (x.getOrElse(i) { 0 }) - (y.getOrElse(i) { 0 })
            if (d != 0) return d > 0
        }
        return false
    }

    private fun check(done: ((String) -> Unit)?) {
        val current = BuildConfig.VERSION_NAME
        val st = synchronized(this) { state.optString("status") }
        if (st == "downloading" || st == "ready") {
            done?.invoke(JSONObject().put("ok", true).put("available", true).put("latest", state.optString("version")).toString())
            return
        }
        try {
            set("status" to "checking", "error" to null)
            val c = URL(api).openConnection() as HttpURLConnection
            c.setRequestProperty("Accept", "application/vnd.github+json")
            c.setRequestProperty("User-Agent", "YouCanSignEverything-Android")
            c.connectTimeout = 15000; c.readTimeout = 15000
            if (c.responseCode != 200) throw Exception("GitHub answered ${c.responseCode}")
            val rel = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            val latest = rel.optString("tag_name").removePrefix("v")
            val assets = rel.optJSONArray("assets")
            var url: String? = null
            if (assets != null) for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.optString("name").lowercase().endsWith(".apk")) url = a.optString("browser_download_url")
            }
            val available = newer(latest, current) && url != null
            log("check: current $current, latest $latest, apk ${url != null}")
            done?.invoke(JSONObject().put("ok", true).put("latest", latest).put("available", available).toString())
            if (!available) { set("status" to "current", "version" to latest); return }
            download(url!!, latest)
        } catch (e: Exception) {
            log("check failed ${e.message}")
            set("status" to "error", "error" to (e.message ?: "check failed"))
            done?.invoke(JSONObject().put("ok", false).put("error", e.message ?: "check failed").toString())
        }
    }

    private fun download(url: String, version: String) {
        if (busy) return
        busy = true
        try {
            set("status" to "downloading", "version" to version, "percent" to 0)
            var u = URL(url)
            var c: HttpURLConnection
            var hops = 0
            while (true) { // GitHub redirects to its CDN
                c = u.openConnection() as HttpURLConnection
                c.instanceFollowRedirects = false
                c.setRequestProperty("User-Agent", "YouCanSignEverything-Android")
                c.connectTimeout = 20000; c.readTimeout = 30000
                val code = c.responseCode
                if (code in 300..399 && hops++ < 5) { u = URL(u, c.getHeaderField("Location")); c.disconnect(); continue }
                if (code != 200) throw Exception("download answered $code")
                break
            }
            val total = c.contentLengthLong
            val tmp = File(dir, "download.part")
            var got = 0L
            var lastPct = -1
            c.inputStream.use { inp ->
                tmp.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = inp.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        got += n
                        if (total > 0) {
                            val pct = (got * 100 / total).toInt()
                            if (pct != lastPct && pct % 5 == 0) { lastPct = pct; set("percent" to pct) }
                        }
                    }
                }
            }
            if (total > 0 && got != total) throw Exception("download incomplete")
            apk.delete()
            tmp.renameTo(apk)
            log("downloaded $version ($got bytes)")
            set("status" to "ready", "version" to version, "percent" to 100)
        } catch (e: Exception) {
            log("download failed ${e.message}")
            set("status" to "error", "error" to (e.message ?: "download failed"))
        } finally {
            busy = false
        }
    }

    /** Opens Android's installer for the downloaded update (asks once to allow installs from this app). */
    fun install() {
        if (!apk.exists()) { Toast.makeText(act, "No update downloaded yet", Toast.LENGTH_SHORT).show(); return }
        if (!act.packageManager.canRequestPackageInstalls()) {
            Toast.makeText(act, "Allow \"Install unknown apps\" for You Can Sign Everything, then tap Install update again.", Toast.LENGTH_LONG).show()
            act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.packageName)))
            return
        }
        log("installing ${state.optString("version")}")
        val uri = FileProvider.getUriForFile(act, act.packageName + ".files", apk)
        act.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
