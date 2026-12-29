package dev.haelp.dsh

import dev.haelp.dsh.data.Outbox
import dev.haelp.dsh.data.OutboxFile
import dev.haelp.dsh.data.TooLargeException
import java.io.File
import java.io.InputStream
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OutboxTest {
    @get:Rule val folder = TemporaryFolder()

    private val root get() = folder.root.resolve("outbox")

    private suspend fun Outbox.queue(text: String, at: Long, open: (() -> InputStream)? = null) = add(
        text, "s", null, "UTC", at, listOfNotNull(open?.let { OutboxFile("a.txt", "text/plain") to it }),
    )

    @Test
    fun `queued prompts survive a restart in order with their attachments and ids`() = runBlocking {
        val first = Outbox(root).queue("second", 2) { "hello".byteInputStream() }
        Outbox(root).queue("first", 1)
        val reopened = Outbox(root)
        assertEquals(listOf("first", "second"), reopened.items.value.map { it.text })
        val request = reopened.request(reopened.items.value.last())
        assertEquals(first.id, request.requestId)
        assertEquals("aGVsbG8=", request.attachments.single().data)

        reopened.setError(first.id, "refused")
        assertEquals("refused", Outbox(root).items.value.last().error)
        reopened.remove(first.id)
        assertEquals(1, Outbox(root).items.value.size)
    }

    @Test
    fun `a prompt that could not be saved leaves nothing to send`() {
        val outbox = Outbox(root)
        val endless = object : InputStream() {
            override fun read() = 0
            override fun read(buffer: ByteArray, offset: Int, length: Int) = length
        }
        assertThrows(TooLargeException::class.java) { runBlocking { outbox.queue("big", 1) { endless } } }
        File(root, "half-written").mkdirs()
        assertTrue(outbox.items.value.isEmpty())
        assertTrue(Outbox(root).items.value.isEmpty())
    }
}
