package io.github.scrolllens.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import java.io.ByteArrayOutputStream
import kotlin.math.max

object ShareIntentParser {

    internal fun escapeJsonString(input: String): String {
        val sb = StringBuilder(input.length + 16)
        for (ch in input) {
            when (ch) {
                '\\' -> sb.append("\\\\")
                '"' -> sb.append("\\\"")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append(String.format("\\u%04x", ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        return sb.toString()
    }

    fun buildTextShareJson(subject: String?, text: String?): String? {
        val sub = subject?.trim().orEmpty()
        val body = text?.trim().orEmpty()
        val combined = when {
            sub.isNotEmpty() && body.isNotEmpty() && !body.contains(sub) -> "$sub\n$body"
            body.isNotEmpty() -> body
            sub.isNotEmpty() -> sub
            else -> return null
        }
        return "{\"type\":\"text\",\"text\":\"${escapeJsonString(combined)}\"}"
    }

    fun buildImageShareJson(
        base64Data: String,
        mimeType: String = "image/jpeg",
        captionText: String? = null
    ): String {
        val cleanMime = mimeType.ifBlank { "image/jpeg" }
        val caption = captionText?.trim().orEmpty()
        val textField = if (caption.isNotEmpty()) ",\"text\":\"${escapeJsonString(caption)}\"" else ""
        return "{\"type\":\"image\",\"imageBase64\":\"${escapeJsonString(base64Data)}\",\"mimeType\":\"${escapeJsonString(cleanMime)}\"$textField}"
    }

    fun looksLikeExternalBookShare(text: String?): Boolean {
        val trimmed = text?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.length > 1500) return false
        val lower = trimmed.lowercase()
        if (
            lower.contains("fanqienovel.com") ||
            lower.contains("changdunovel.com") ||
            lower.contains("qidian.com")
        ) {
            return true
        }
        val hasPlatformWord = trimmed.contains("番茄") || trimmed.contains("起点")
        val hasBookTitle = trimmed.contains('《') && trimmed.contains('》')
        return hasPlatformWord && hasBookTitle
    }

    fun buildClipboardHintJson(text: String): String {
        return "{\"text\":\"${escapeJsonString(text.trim())}\"}"
    }

    fun encodeSharedImageUri(context: Context, uri: Uri, maxDim: Int = 1600): Pair<String, String>? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            context.contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, bounds)
            }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

            var sampleSize = 1
            val longest = max(bounds.outWidth, bounds.outHeight)
            while (longest / sampleSize > maxDim * 2) {
                sampleSize *= 2
            }

            val opts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
            val decoded = context.contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, opts)
            } ?: return null

            val scaled = scaleDownIfNeeded(decoded, maxDim)
            val baos = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, 82, baos)
            if (scaled !== decoded) {
                scaled.recycle()
            }
            decoded.recycle()

            val encoded = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
            Pair(encoded, "image/jpeg")
        } catch (_: Exception) {
            null
        }
    }

    private fun scaleDownIfNeeded(bitmap: Bitmap, maxDim: Int): Bitmap {
        val w = bitmap.width
        val h = bitmap.height
        val longest = max(w, h)
        if (longest <= maxDim) return bitmap
        val ratio = maxDim.toFloat() / longest.toFloat()
        val targetW = max(1, (w * ratio).toInt())
        val targetH = max(1, (h * ratio).toInt())
        return Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
    }
}
