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
}
