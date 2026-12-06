package com.geniusapps.youcansigneverything

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/**
 * You Can Sign Everything for Android: a WebView running the same screens as the desktop app
 * (renderer/), with renderer/android-api.js standing in for the desktop's window.api.
 */
class MainActivity : AppCompatActivity() {
    lateinit var web: WebView
    private var pageReady = false
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    lateinit var updater: Updater

    /** PDFs handed to the app ("Open with" / Share), waiting for the page to take them. */
    private val launchFiles = ArrayDeque<JSONObject>()

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        val data = res.data
        val uris = mutableListOf<Uri>()
        if (res.resultCode == RESULT_OK && data != null) {
            val clip = data.clipData
            if (clip != null) for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
            else data.data?.let { uris.add(it) }
        }
        cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        updater = Updater(this)
        web = WebView(this)
        setContentView(web)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            setSupportZoom(false)
            builtInZoomControls = false
            textZoom = 100
        }
        web.addJavascriptInterface(Bridge(this), "AndroidBridge")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.host == "appassets.androidplatform.net") return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, u)) } // links open in the browser
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                pageReady = true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/pdf"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                return try {
                    pickFiles.launch(i); true
                } catch (e: Exception) {
                    fileCallback = null; false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // let the page close a menu / popup / drawer first
                web.evaluateJavascript("(window.__androidBack && window.__androidBack()) ? 1 : 0") { r ->
                    if (r != "1") moveTaskToBack(true)
                }
            }
        })

        handleIntent(intent)
        web.loadUrl("https://appassets.androidplatform.net/assets/www/renderer/index.html")
        updater.checkOnStart()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (handleIntent(intent) && pageReady) emit("open-file", null)
    }

    override fun onResume() {
        super.onResume()
        updater.checkIfStale()
    }

    /** Reads PDFs from a VIEW / SEND intent into launchFiles. */
    private fun handleIntent(intent: Intent?): Boolean {
        if (intent == null) return false
        val uris = mutableListOf<Uri>()
        when (intent.action) {
            Intent.ACTION_VIEW -> intent.data?.let { uris.add(it) }
            Intent.ACTION_SEND -> streamExtra(intent)?.let { uris.add(it) }
            Intent.ACTION_SEND_MULTIPLE -> uris.addAll(streamListExtra(intent))
        }
        var added = false
        for (u in uris) {
            try {
                val bytes = contentResolver.openInputStream(u)?.use { it.readBytes() } ?: continue
                launchFiles.addLast(JSONObject().put("name", displayName(u)).put("b64", Base64.encodeToString(bytes, Base64.NO_WRAP)))
                added = true
            } catch (e: Exception) {
                android.widget.Toast.makeText(this, "Could not open that PDF: ${e.message}", android.widget.Toast.LENGTH_LONG).show()
            }
        }
        intent.action = null // don't reopen on rotation / recreate
        return added
    }

    @Suppress("DEPRECATION")
    private fun streamExtra(i: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else i.getParcelableExtra(Intent.EXTRA_STREAM)

    @Suppress("DEPRECATION")
    private fun streamListExtra(i: Intent): List<Uri> =
        (if (Build.VERSION.SDK_INT >= 33) i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else i.getParcelableArrayListExtra(Intent.EXTRA_STREAM)) ?: emptyList()

    private fun displayName(u: Uri): String {
        var name: String? = null
        runCatching {
            contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) name = c.getString(0)
            }
        }
        if (name.isNullOrBlank()) name = u.lastPathSegment?.substringAfterLast('/')
        if (name.isNullOrBlank()) name = "Document.pdf"
        return if (name!!.lowercase().endsWith(".pdf")) name!! else "$name.pdf"
    }

    /** Next PDF waiting to be opened, as JSON {name, b64}; "" when there is none. Called from JS. */
    fun takeLaunchFile(): String = synchronized(launchFiles) { launchFiles.removeFirstOrNull()?.toString() ?: "" }

    /** Native → page event: window.__androidEvent(name, json). */
    fun emit(name: String, json: String?) {
        val arg = if (json == null) "null" else JSONObject.quote(json)
        runOnUiThread {
            web.evaluateJavascript("window.__androidEvent && window.__androidEvent(${JSONObject.quote(name)}, $arg)", null)
        }
    }

    /** Native → page reply to an async bridge call. */
    fun reply(id: String, json: String) {
        runOnUiThread {
            web.evaluateJavascript("window.__androidReply && window.__androidReply(${JSONObject.quote(id)}, ${JSONObject.quote(json)})", null)
        }
    }
}
