package io.github.scrolllens.app

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.DataOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

data class ScannedBookEntry(
    val uri: String,
    val name: String,
    val title: String,
    val ext: String,
    val sizeBytes: Long,
    val lastModified: Long,
    val relativePath: String
)

object LocalBookScanner {

    val SUPPORTED_EXTENSIONS = setOf(
        "txt", "epub", "mobi", "azw3", "azw", "fb2", "pdf", "docx", "md", "markdown", "html", "htm", "zip"
    )

    private val IGNORED_DIR_NAMES = setOf(
        "android", "dcim", "pictures", "music", "movies",
        "alarms", "notifications", "ringtones", "podcasts", ".thumbnails"
    )

    private val TRAILING_TAG_REGEX = Regex(
        """[\[(【（](?:精校|校对|全本|完本|完整版|未删节|txt|epub)[^\]\)】）]*[\])】）]""",
        RegexOption.IGNORE_CASE
    )

    fun extractExtension(name: String): String {
        val dot = name.lastIndexOf('.')
        if (dot <= 0 || dot == name.length - 1) return ""
        return name.substring(dot + 1).lowercase()
    }

    fun isSupportedBookFileName(name: String): Boolean {
        val trimmed = name.trim()
        if (trimmed.isEmpty() || trimmed.startsWith(".")) return false
        return SUPPORTED_EXTENSIONS.contains(extractExtension(trimmed))
    }

    fun shouldSkipDirectory(name: String): Boolean {
        val lower = name.trim().lowercase()
        if (lower.isEmpty() || lower.startsWith(".")) return true
        return IGNORED_DIR_NAMES.contains(lower)
    }

    fun cleanBookTitle(fileName: String): String {
        val dot = fileName.lastIndexOf('.')
        val stem = if (dot > 0) fileName.substring(0, dot) else fileName
        val cleaned = TRAILING_TAG_REGEX.replace(stem, "").trim()
        return cleaned.ifBlank { stem }
    }

    fun buildScanResultJson(folderName: String, items: List<ScannedBookEntry>): String {
        val sb = StringBuilder(256 + items.size * 180)
        sb.append("{\"type\":\"scan_result\",\"folderName\":\"")
        sb.append(ShareIntentParser.escapeJsonString(folderName))
        sb.append("\",\"items\":[")
        items.forEachIndexed { idx, item ->
            if (idx > 0) sb.append(',')
            sb.append("{\"uri\":\"").append(ShareIntentParser.escapeJsonString(item.uri)).append('"')
            sb.append(",\"name\":\"").append(ShareIntentParser.escapeJsonString(item.name)).append('"')
            sb.append(",\"title\":\"").append(ShareIntentParser.escapeJsonString(item.title)).append('"')
            sb.append(",\"ext\":\"").append(ShareIntentParser.escapeJsonString(item.ext)).append('"')
            sb.append(",\"sizeBytes\":").append(item.sizeBytes)
            sb.append(",\"lastModified\":").append(item.lastModified)
            sb.append(",\"relativePath\":\"").append(ShareIntentParser.escapeJsonString(item.relativePath)).append("\"}")
        }
        sb.append("]}")
        return sb.toString()
    }

    fun scanTreeUri(
        context: Context,
        treeUri: Uri,
        maxDepth: Int = 3,
        maxItems: Int = 200
    ): Pair<String, List<ScannedBookEntry>> {
        val resolver = context.contentResolver
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)

        var folderName = "已选书库文件夹"
        resolver.query(
            rootDocUri,
            arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
            null,
            null,
            null
        )?.use { c ->
            if (c.moveToFirst()) {
                val dn = c.getString(0)
                if (!dn.isNullOrBlank()) folderName = dn
            }
        }

        val collected = mutableListOf<ScannedBookEntry>()
        val visitedDirs = mutableSetOf<String>()
        val queue = ArrayDeque<Triple<String, Int, String>>()
        queue.add(Triple(rootDocId, 0, ""))

        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED
        )

        while (queue.isNotEmpty() && collected.size < maxItems) {
            val (dirDocId, depth, relPrefix) = queue.removeFirst()
            if (!visitedDirs.add(dirDocId)) continue

            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, dirDocId)
            resolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                val modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

                while (cursor.moveToNext() && collected.size < maxItems) {
                    val docId = if (idIdx >= 0) cursor.getString(idIdx) else null
                    val name = if (nameIdx >= 0) cursor.getString(nameIdx) else null
                    val mime = if (mimeIdx >= 0) cursor.getString(mimeIdx) else ""
                    if (docId.isNullOrBlank() || name.isNullOrBlank()) continue

                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                        if (depth < maxDepth && !shouldSkipDirectory(name)) {
                            val nextPrefix = if (relPrefix.isEmpty()) name else "$relPrefix/$name"
                            queue.add(Triple(docId, depth + 1, nextPrefix))
                        }
                    } else if (isSupportedBookFileName(name)) {
                        val fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                        val sizeBytes = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) cursor.getLong(sizeIdx) else 0L
                        val lastMod = if (modIdx >= 0 && !cursor.isNull(modIdx)) cursor.getLong(modIdx) else 0L
                        val relPath = if (relPrefix.isEmpty()) name else "$relPrefix/$name"
                        collected.add(
                            ScannedBookEntry(
                                uri = fileUri.toString(),
                                name = name,
                                title = cleanBookTitle(name),
                                ext = extractExtension(name),
                                sizeBytes = sizeBytes,
                                lastModified = lastMod,
                                relativePath = relPath
                            )
                        )
                    }
                }
            }
        }

        collected.sortByDescending { it.lastModified }
        return Pair(folderName, collected)
    }

    fun uploadBookUri(
        context: Context,
        serverBaseUrl: String,
        authToken: String,
        fileUri: Uri,
        fileName: String
    ): Pair<Boolean, String> {
        val cleanBase = serverBaseUrl.trimEnd('/')
        if (cleanBase.isEmpty()) return Pair(false, "未配置服务器地址")

        val boundary = "----ScrollLensBoundary${UUID.randomUUID()}"
        var conn: HttpURLConnection? = null
        return try {
            val safeName = fileName.replace("\"", "_").replace("\r", "").replace("\n", "")
            val headerBytes = (
                "--$boundary\r\n" +
                    "Content-Disposition: form-data; name=\"file\"; filename=\"$safeName\"\r\n" +
                    "Content-Type: application/octet-stream\r\n\r\n"
                ).toByteArray(Charsets.UTF_8)
            val footerBytes = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)

            conn = (URL("$cleanBase/api/v1/books").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                doInput = true
                useCaches = false
                connectTimeout = 15_000
                readTimeout = 180_000
                setChunkedStreamingMode(65_536)
                setRequestProperty("Authorization", "Bearer $authToken")
                setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            }

            DataOutputStream(conn.outputStream).use { out ->
                out.write(headerBytes)
                val inputStream = context.contentResolver.openInputStream(fileUri)
                    ?: throw IllegalStateException("无法读取文件：$fileName")
                BufferedInputStream(inputStream).use { input ->
                    val buf = ByteArray(32_768)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                    }
                }
                out.write(footerBytes)
                out.flush()
            }

            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code in 200..299) {
                Pair(true, "ok")
            } else {
                val detail = try {
                    JSONObject(body).optString("detail").takeIf { it.isNotBlank() } ?: "HTTP $code"
                } catch (_: Exception) {
                    "HTTP $code"
                }
                Pair(false, "$fileName: $detail")
            }
        } catch (e: Exception) {
            Pair(false, "$fileName: ${e.localizedMessage ?: e.javaClass.simpleName}")
        } finally {
            conn?.disconnect()
        }
    }
}
