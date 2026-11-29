package io.github.scrolllens.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareIntentParserTest {

    @Test
    fun buildTextShareJsonCombinesSubjectAndFanqieLink() {
        val json = ShareIntentParser.buildTextShareJson(
            "十日终焉",
            "我在番茄小说看《十日终焉》 https://fanqienovel.com/page/7143038691944959011"
        )
        assertNotNull(json)
        assertTrue(json!!.contains("\"type\":\"text\""))
        assertTrue(json.contains("https://fanqienovel.com/page/7143038691944959011"))
        assertEquals(null, ShareIntentParser.buildTextShareJson("   ", null))
        assertNull(ShareIntentParser.buildTextShareJson(null, ""))
    }

    @Test
    fun buildTextShareJsonEscapesQuotesAndNewlines() {
        val json = ShareIntentParser.buildTextShareJson(
            "摘录",
            "他说：\"这是测试\"\n下一行"
        )
        assertNotNull(json)
        assertTrue(json!!.contains("\\\"这是测试\\\""))
        assertTrue(json.contains("\\n"))
    }

    @Test
    fun buildImageShareJsonIncludesBase64MimeAndOptionalCaption() {
        val json = ShareIntentParser.buildImageShareJson("abc123==", "image/jpeg", "这是谁？")
        assertTrue(json.contains("\"type\":\"image\""))
        assertTrue(json.contains("\"imageBase64\":\"abc123==\""))
        assertTrue(json.contains("\"mimeType\":\"image/jpeg\""))
        assertTrue(json.contains("\"text\":\"这是谁？\""))
    }

    @Test
    fun looksLikeExternalBookShareRecognizesFanqieAndQidian() {
        assertTrue(ShareIntentParser.looksLikeExternalBookShare("https://fanqienovel.com/page/7143038691944959011"))
        assertTrue(ShareIntentParser.looksLikeExternalBookShare("我在起点看《诡秘之主》"))
        assertTrue(ShareIntentParser.looksLikeExternalBookShare("番茄小说《十日终焉》太好看了"))
        assertTrue(!ShareIntentParser.looksLikeExternalBookShare("普通剪贴板文本 hello world"))
        assertTrue(!ShareIntentParser.looksLikeExternalBookShare(null))
        val hintJson = ShareIntentParser.buildClipboardHintJson("我在起点看《诡秘之主》")
        assertTrue(hintJson.contains("\"text\":\"我在起点看《诡秘之主》\""))
    }
}
