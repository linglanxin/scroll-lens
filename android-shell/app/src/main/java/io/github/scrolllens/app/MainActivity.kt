package io.github.scrolllens.app

import android.annotation.SuppressLint
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.view.View
import org.json.JSONArray
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import android.widget.FrameLayout
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowInsetsControllerCompat
import com.google.android.material.button.MaterialButton

class MainActivity : AppCompatActivity() {

    private lateinit var serverStore: ServerStore
    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var errorOverlay: LinearLayout
    private lateinit var tvErrorDetail: TextView
    private lateinit var btnRetry: MaterialButton
    private lateinit var btnSwitchServer: MaterialButton

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var loadedServerUrl: String? = null
    private var lastBackPressedMs: Long = 0L
    private var launchingServerConfig: Boolean = false
    private var pageLoaded: Boolean = false
    @Volatile
    private var pendingShareJson: String? = null
    @Volatile
    private var pendingClipboardHintText: String? = null
    private var lastPromptedClipboardText: String = ""

    private val appPrefs by lazy {
        getSharedPreferences("scroll_lens_prefs", Context.MODE_PRIVATE)
    }

    private val folderPickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) {
            val uri = result.data?.data
            if (uri != null) {
                try {
                    contentResolver.takePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                } catch (_: Exception) {
                }
                appPrefs.edit().putString(KEY_SAVED_SCAN_TREE_URI, uri.toString()).apply()
                startScanForTreeUri(uri)
                return@registerForActivityResult
            }
        }
        dispatchLocalScanEvent("{\"type\":\"scan_cancelled\"}")
    }

    private val serverConfigLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        launchingServerConfig = false
        val active = serverStore.getActiveServer()
        if (active == null) {
            finish()
        } else if (loadedServerUrl != active.url) {
            loadServer(active.url)
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        if (callback == null) return@registerForActivityResult

        val uris: Array<Uri>? = if (result.resultCode == RESULT_OK) {
            val data = result.data
            when {
                data?.clipData != null -> {
                    val clip = data.clipData!!
                    Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
                }
                data?.data != null -> arrayOf(data.data!!)
                else -> null
            }
        } else {
            null
        }
        callback.onReceiveValue(uris)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        serverStore = ServerStore(this)
        rootContainer = findViewById(R.id.rootContainer)
        webView = findViewById(R.id.webView)
        progressBar = findViewById(R.id.progressBar)
        errorOverlay = findViewById(R.id.errorOverlay)
        tvErrorDetail = findViewById(R.id.tvErrorDetail)
        btnRetry = findViewById(R.id.btnRetry)
        btnSwitchServer = findViewById(R.id.btnSwitchServer)

        configureWebView()
        configureListeners()
        registerBackNavigation()

        val active = serverStore.ensureDefaultServer(
            BuildConfig.DEFAULT_SERVER_URL,
            BuildConfig.DEFAULT_SERVER_NAME
        )
        handleIncomingShareIntent(intent)
        if (active == null) {
            launchServerConfigOnce()
        } else {
            loadServer(active.url)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingShareIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        val active = serverStore.getActiveServer()
        if (active == null) {
            launchServerConfigOnce()
            return
        }
        if (loadedServerUrl != active.url) {
            loadServer(active.url)
        }
    }

    private fun launchServerConfigOnce() {
        if (launchingServerConfig) return
        launchingServerConfig = true
        serverConfigLauncher.launch(Intent(this, ServerConfigActivity::class.java))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            useWideViewPort = true
            loadWithOverviewMode = true
            userAgentString = "$userAgentString ScrollLensAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.addJavascriptInterface(ScrollLensBridge(this, serverStore), "ScrollLensApp")

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                pageLoaded = false
                errorOverlay.visibility = View.GONE
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                pageLoaded = true
                progressBar.visibility = View.GONE
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    progressBar.visibility = View.GONE
                    val desc = error?.description?.toString()?.takeIf { it.isNotBlank() }
                        ?: getString(R.string.offline_desc)
                    tvErrorDetail.text = desc
                    errorOverlay.visibility = View.VISIBLE
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback

                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    // Use "*/*" without strict EXTRA_MIME_TYPES so Android file pickers
                    // do not gray out ebook formats like .mobi, .azw3, .fb2, or .md.
                    type = "*/*"
                }
                return try {
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }
    }

    private fun configureListeners() {
        btnRetry.setOnClickListener {
            errorOverlay.visibility = View.GONE
            val currentUrl = serverStore.getActiveServer()?.url
            if (currentUrl != null) {
                loadServer(currentUrl)
            }
        }
        btnSwitchServer.setOnClickListener {
            launchServerConfigOnce()
        }
    }

    private fun registerBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "(function(){ return Boolean(window.__scrollLensHandleBack && window.__scrollLensHandleBack()); })()"
                ) { raw ->
                    if (raw == "true") {
                        return@evaluateJavascript
                    }
                    if (webView.canGoBack()) {
                        webView.goBack()
                        return@evaluateJavascript
                    }
                    val now = System.currentTimeMillis()
                    if (now - lastBackPressedMs < 2000L) {
                        finish()
                    } else {
                        lastBackPressedMs = now
                        Toast.makeText(
                            this@MainActivity,
                            R.string.back_press_exit_hint,
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                }
            }
        })
    }

    private fun loadServer(url: String) {
        loadedServerUrl = url
        pageLoaded = false
        errorOverlay.visibility = View.GONE
        webView.loadUrl(url)
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        if (intent == null || intent.action != Intent.ACTION_SEND) return
        val mime = intent.type.orEmpty().lowercase()
        val extraText = intent.getStringExtra(Intent.EXTRA_TEXT)
        val extraSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT)

        if (mime.startsWith("image/")) {
            @Suppress("DEPRECATION")
            val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) ?: return
            Thread {
                val encoded = ShareIntentParser.encodeSharedImageUri(this, uri)
                if (encoded != null) {
                    val json = ShareIntentParser.buildImageShareJson(
                        base64Data = encoded.first,
                        mimeType = encoded.second,
                        captionText = extraText
                    )
                    runOnUiThread { deliverShareJson(json) }
                }
            }.start()
        } else if (mime.startsWith("text/") || extraText != null || extraSubject != null) {
            val json = ShareIntentParser.buildTextShareJson(extraSubject, extraText) ?: return
            deliverShareJson(json)
        }
    }

    private fun deliverShareJson(json: String) {
        pendingShareJson = json
        if (!pageLoaded) return
        webView.evaluateJavascript(
            "(function(){ if (window.__scrollLensReceiveShare) { window.__scrollLensReceiveShare($json); return 'ok'; } return 'wait'; })()"
        ) { result ->
            if (result == "\"ok\"") {
                pendingShareJson = null
            }
        }
    }

    fun consumePendingShare(): String {
        val current = pendingShareJson ?: ""
        pendingShareJson = null
        return current
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) return
        webView.postDelayed({
            try {
                val clip = readClipboardTextOnMain()
                if (ShareIntentParser.looksLikeExternalBookShare(clip) && clip != lastPromptedClipboardText) {
                    lastPromptedClipboardText = clip
                    deliverClipboardHint(clip)
                }
            } catch (_: Exception) {
            }
        }, 120L)
    }

    private fun readClipboardTextOnMain(): String {
        return try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return ""
            val item = cm.primaryClip?.getItemAt(0) ?: return ""
            item.coerceToText(this)?.toString()?.trim().orEmpty()
        } catch (_: Exception) {
            ""
        }
    }

    fun readClipboardTextSync(): String {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return readClipboardTextOnMain()
        }
        val ref = AtomicReference("")
        val latch = CountDownLatch(1)
        runOnUiThread {
            try {
                ref.set(readClipboardTextOnMain())
            } finally {
                latch.countDown()
            }
        }
        latch.await(600L, TimeUnit.MILLISECONDS)
        return ref.get()
    }

    private fun deliverClipboardHint(text: String) {
        pendingClipboardHintText = text
        if (!pageLoaded) return
        val hintJson = ShareIntentParser.buildClipboardHintJson(text)
        webView.evaluateJavascript(
            "(function(){ if (window.__scrollLensReceiveClipboardHint) { window.__scrollLensReceiveClipboardHint($hintJson); return 'ok'; } return 'wait'; })()"
        ) { result ->
            if (result == "\"ok\"") {
                pendingClipboardHintText = null
            }
        }
    }

    fun consumePendingClipboardHint(): String {
        val current = pendingClipboardHintText ?: ""
        pendingClipboardHintText = null
        return current
    }

    fun hasSavedScanFolder(): Boolean {
        return getValidSavedTreeUri() != null
    }

    private fun getValidSavedTreeUri(): Uri? {
        val raw = appPrefs.getString(KEY_SAVED_SCAN_TREE_URI, null)?.takeIf { it.isNotBlank() }
            ?: return null
        val uri = try {
            Uri.parse(raw)
        } catch (_: Exception) {
            return null
        }
        val hasPerm = try {
            contentResolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }
        } catch (_: Exception) {
            false
        }
        return if (hasPerm) uri else null
    }

    fun triggerLocalBookScan(forcePickFolder: Boolean) {
        val saved = if (!forcePickFolder) getValidSavedTreeUri() else null
        if (saved != null) {
            startScanForTreeUri(saved)
            return
        }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            )
        }
        try {
            folderPickerLauncher.launch(intent)
        } catch (e: Exception) {
            val msg = ShareIntentParser.escapeJsonString(e.localizedMessage ?: "无法打开文件夹选择器")
            dispatchLocalScanEvent("{\"type\":\"scan_error\",\"message\":\"$msg\"}")
        }
    }

    private fun startScanForTreeUri(treeUri: Uri) {
        dispatchLocalScanEvent("{\"type\":\"scan_started\"}")
        Thread {
            try {
                val (folderName, items) = LocalBookScanner.scanTreeUri(this, treeUri)
                val payload = LocalBookScanner.buildScanResultJson(folderName, items)
                runOnUiThread { dispatchLocalScanEvent(payload) }
            } catch (e: Exception) {
                appPrefs.edit().remove(KEY_SAVED_SCAN_TREE_URI).apply()
                val msg = ShareIntentParser.escapeJsonString(e.localizedMessage ?: "扫描本地目录失败")
                runOnUiThread {
                    dispatchLocalScanEvent("{\"type\":\"scan_error\",\"message\":\"$msg\"}")
                }
            }
        }.start()
    }

    fun importScannedBookUris(urisJson: String, authToken: String) {
        val serverUrl = serverStore.getActiveServer()?.url.orEmpty()
        Thread {
            val targets = mutableListOf<Pair<String, String>>()
            try {
                val arr = JSONArray(urisJson)
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i)
                    if (obj != null) {
                        val u = obj.optString("uri")
                        val n = obj.optString("name", "novel_${i + 1}.txt")
                        if (u.isNotBlank()) targets.add(Pair(u, n))
                    } else {
                        val u = arr.optString(i)
                        if (u.isNotBlank()) targets.add(Pair(u, "novel_${i + 1}.txt"))
                    }
                }
            } catch (e: Exception) {
                val msg = ShareIntentParser.escapeJsonString(e.localizedMessage ?: "导入列表解析失败")
                runOnUiThread {
                    dispatchLocalScanEvent("{\"type\":\"scan_error\",\"message\":\"$msg\"}")
                }
                return@Thread
            }

            var imported = 0
            var failed = 0
            val errors = mutableListOf<String>()
            val total = targets.size

            targets.forEachIndexed { idx, (uriStr, fileName) ->
                val escapedName = ShareIntentParser.escapeJsonString(fileName)
                runOnUiThread {
                    dispatchLocalScanEvent(
                        "{\"type\":\"import_progress\",\"current\":${idx + 1},\"total\":$total,\"name\":\"$escapedName\"}"
                    )
                }
                val (ok, detail) = LocalBookScanner.uploadBookUri(
                    context = this,
                    serverBaseUrl = serverUrl,
                    authToken = authToken,
                    fileUri = Uri.parse(uriStr),
                    fileName = fileName
                )
                if (ok) {
                    imported += 1
                } else {
                    failed += 1
                    errors.add(detail)
                }
            }

            val errsJson = errors.joinToString(",") { "\"${ShareIntentParser.escapeJsonString(it)}\"" }
            runOnUiThread {
                dispatchLocalScanEvent(
                    "{\"type\":\"import_done\",\"imported\":$imported,\"failed\":$failed,\"errors\":[$errsJson]}"
                )
            }
        }.start()
    }

    private fun dispatchLocalScanEvent(eventJson: String) {
        webView.evaluateJavascript(
            "(function(){ if (window.__scrollLensLocalScanEvent) { window.__scrollLensLocalScanEvent($eventJson); } })()",
            null
        )
    }

    companion object {
        private const val KEY_SAVED_SCAN_TREE_URI = "saved_scan_tree_uri"
    }

    @Suppress("DEPRECATION")
    fun applySystemBarTheme(isDark: Boolean) {
        val statusColor = Color.parseColor(if (isDark) "#15171A" else "#FFFFFF")
        val navColor = Color.parseColor(if (isDark) "#0E0F11" else "#F8F8F6")
        window.statusBarColor = statusColor
        window.navigationBarColor = navColor
        rootContainer.setBackgroundColor(statusColor)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }
}
