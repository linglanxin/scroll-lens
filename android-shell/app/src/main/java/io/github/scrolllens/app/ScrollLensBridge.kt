package io.github.scrolllens.app

import android.app.Activity
import android.content.Intent
import android.webkit.JavascriptInterface

class ScrollLensBridge(
    private val activity: Activity,
    private val serverStore: ServerStore
) {

    @JavascriptInterface
    fun openServerConfig() {
        activity.runOnUiThread {
            activity.startActivity(Intent(activity, ServerConfigActivity::class.java))
        }
    }

    @JavascriptInterface
    fun getServerUrl(): String {
        return serverStore.getActiveServer()?.url ?: ""
    }

    @JavascriptInterface
    fun getAppVersion(): String {
        return BuildConfig.VERSION_NAME
    }

    @JavascriptInterface
    fun setSystemTheme(isDark: Boolean) {
        activity.runOnUiThread {
            (activity as? MainActivity)?.applySystemBarTheme(isDark)
        }
    }

    @JavascriptInterface
    fun consumePendingShare(): String {
        return (activity as? MainActivity)?.consumePendingShare() ?: ""
    }

    @JavascriptInterface
    fun readClipboardText(): String {
        return (activity as? MainActivity)?.readClipboardTextSync() ?: ""
    }

    @JavascriptInterface
    fun consumePendingClipboardHint(): String {
        return (activity as? MainActivity)?.consumePendingClipboardHint() ?: ""
    }

    @JavascriptInterface
    fun hasSavedScanFolder(): Boolean {
        return (activity as? MainActivity)?.hasSavedScanFolder() ?: false
    }

    @JavascriptInterface
    fun scanLocalBooks(forcePickFolder: Boolean) {
        activity.runOnUiThread {
            (activity as? MainActivity)?.triggerLocalBookScan(forcePickFolder)
        }
    }

    @JavascriptInterface
    fun importScannedBooks(urisJson: String, authToken: String) {
        (activity as? MainActivity)?.importScannedBookUris(urisJson, authToken)
    }
}
