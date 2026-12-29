package dev.haelp.dsh

import dev.haelp.dsh.data.Answer
import dev.haelp.dsh.data.AnswerItem
import dev.haelp.dsh.data.ApiException
import dev.haelp.dsh.data.Kind
import dev.haelp.dsh.data.Pairing
import dev.haelp.dsh.data.json
import dev.haelp.dsh.push.PushMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushMessageTest {
    private fun parse(text: String) = PushMessage.parse(text.toByteArray())

    @Test
    fun `a shortened request never counts as complete`() {
        fun request(fields: String) = (parse(
            """{"type":"event","kind":"approval","sessionId":"s","title":"T","body":"bash","at":5,"interaction":{"id":"i","tool":"bash"$fields}}""",
        ) as PushMessage.Event).request!!
        assertTrue(request(""","detail":"ls"""").complete)
        assertFalse(request(""","detail":"ls","detailTruncated":true""").complete)
        assertFalse(request("").complete)
        assertEquals(Kind.Approval, request("").kind)
    }

    @Test
    fun `messages from a newer or broken host are ignored`() {
        assertNull(parse("""{"type":"later","x":1}"""))
        assertNull(parse("""{"type":"event","kind":"unheard"}"""))
        assertNull(parse("not json"))
        val status = parse("""{"type":"status","at":1,"more":0,"running":[{"sessionId":"s","label":"L","startedAt":1,"new":true}]}""")
        assertEquals("L", (status as PushMessage.Status).running.single().label)
    }

    @Test
    fun `answers carry only the fields the host accepts`() {
        assertEquals("""{"id":"i","decision":"approve"}""", json.encodeToString(Answer.serializer(), Answer("i", decision = "approve")))
        assertEquals(
            """{"id":"i","answers":[{"id":"q","selected":["a"]}]}""",
            json.encodeToString(Answer.serializer(), Answer("i", answers = listOf(AnswerItem("q", listOf("a"))))),
        )
    }

    @Test
    fun `the pairing challenge matches RFC 7636`() {
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Pairing("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "s").challenge)
    }

    @Test
    fun `only refusals that repeat are permanent`() {
        assertEquals(listOf(400, 404, 422), listOf(400, 401, 404, 408, 422, 429, 500, 502, 503).filter(ApiException::isPermanent))
    }
}
