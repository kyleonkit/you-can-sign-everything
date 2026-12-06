package com.geniusapps.youcansigneverything

import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import androidx.appcompat.app.AlertDialog
import org.json.JSONArray
import org.json.JSONObject

/** window.AndroidBridge — the native half of renderer/android-api.js. Strings in, strings out. */
class Bridge(private val act: MainActivity) {

    @JavascriptInterface
    fun version(): String = BuildConfig.VERSION_NAME

    @JavascriptInterface
    fun takeLaunchFile(): String = act.takeLaunchFile()

    /**
     * Saves a PDF to Downloads/<relDir>/<name> (Android renames on a clash).
     * Returns {uri, path} or {error}.
     */
    @JavascriptInterface
    fun saveFile(relDir: String, name: String, b64: String): String = try {
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        val cleanDir = relDir.split('/').map { it.replace(Regex("[\\\\:*?\"<>|\\x00-\\x1f]"), "").trim() }
            .filter { it.isNotEmpty() && it != "." && it != ".." }.joinToString("/")
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + cleanDir)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val cr = act.contentResolver
        val uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw Exception("could not create the file")
        cr.openOutputStream(uri)?.use { it.write(bytes) } ?: throw Exception("could not write the file")
        cr.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        var finalName = name
        cr.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) finalName = c.getString(0) ?: name
        }
        JSONObject().put("uri", uri.toString()).put("path", "Download/$cleanDir/$finalName").toString()
    } catch (e: Exception) {
        JSONObject().put("error", e.message ?: "save failed").toString()
    }

    /** Opens the share sheet for one or more saved PDFs (JSON array of content URIs). */
    @JavascriptInterface
    fun share(urisJson: String) {
        val arr = JSONArray(urisJson)
        val uris = ArrayList<Uri>()
        for (i in 0 until arr.length()) uris.add(Uri.parse(arr.getString(i)))
        if (uris.isEmpty()) return
        val send = if (uris.size == 1) Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, uris[0])
        else Intent(Intent.ACTION_SEND_MULTIPLE).putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
        send.type = "application/pdf"
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        act.runOnUiThread {
            runCatching { act.startActivity(Intent.createChooser(send, "Share signed PDF").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)) }
        }
    }

    // ---------- updates ----------
    @JavascriptInterface
    fun updateState(): String = act.updater.stateJson()

    @JavascriptInterface
    fun updateCheck(id: String) = act.updater.manualCheck { act.reply(id, it) }

    @JavascriptInterface
    fun updateInstall() = act.runOnUiThread { act.updater.install() }

    @JavascriptInterface
    fun openUpdateLog() = act.runOnUiThread {
        AlertDialog.Builder(act).setTitle("Update log").setMessage(act.updater.logTail()).setPositiveButton("OK", null).show()
    }
}
