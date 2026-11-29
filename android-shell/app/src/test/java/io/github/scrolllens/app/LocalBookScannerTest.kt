package io.github.scrolllens.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalBookScannerTest {

    @Test
    fun isSupportedBookFileNameFiltersNovelFormatsOnly() {
        assertTrue(LocalBookScanner.isSupportedBookFileName("诡秘之主.txt"))
        assertTrue(LocalBookScanner.isSupportedBookFileName("超神机械师.EPUB"))
        assertTrue(LocalBookScanner.isSupportedBookFileName("剑来.azw3"))
        assertTrue(LocalBookScanner.isSupportedBookFileName("三体.mobi"))
        assertFalse(LocalBookScanner.isSupportedBookFileName(".hidden.txt"))
        assertFalse(LocalBookScanner.isSupportedBookFileName("cover.jpg"))
        assertFalse(LocalBookScanner.isSupportedBookFileName("app-release.apk"))
    }

    @Test
    fun cleanBookTitleStripsExtensionAndReleaseTags() {
        assertEquals("诡秘之主", LocalBookScanner.cleanBookTitle("诡秘之主(精校全本).txt"))
        assertEquals("十日终焉", LocalBookScanner.cleanBookTitle("十日终焉【完本TXT】.epub"))
        assertEquals("宿命之环", LocalBookScanner.cleanBookTitle("宿命之环.mobi"))
    }

    @Test
    fun shouldSkipDirectorySkipsHiddenAndMediaDirs() {
        assertTrue(LocalBookScanner.shouldSkipDirectory(".cache"))
        assertTrue(LocalBookScanner.shouldSkipDirectory("Android"))
        assertTrue(LocalBookScanner.shouldSkipDirectory("DCIM"))
        assertFalse(LocalBookScanner.shouldSkipDirectory("Books"))
        assertFalse(LocalBookScanner.shouldSkipDirectory("番茄本地书库"))
    }

    @Test
    fun buildScanResultJsonSerializesAndEscapesProperly() {
        val json = LocalBookScanner.buildScanResultJson(
            "Download",
            listOf(
                ScannedBookEntry(
                    uri = "content://doc/123",
                    name = "测试\"书\".txt",
                    title = "测试\"书\"",
                    ext = "txt",
                    sizeBytes = 102400L,
                    lastModified = 1700000000000L,
                    relativePath = "Novels/测试\"书\".txt"
                )
            )
        )
        assertTrue(json.contains("\"type\":\"scan_result\""))
        assertTrue(json.contains("\"folderName\":\"Download\""))
        assertTrue(json.contains("\\\"书\\\""))
        assertTrue(json.contains("\"sizeBytes\":102400"))
    }
}
