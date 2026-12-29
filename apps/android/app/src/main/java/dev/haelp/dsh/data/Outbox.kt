package dev.haelp.dsh.data

import java.io.File
import java.io.InputStream
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

@Serializable
data class OutboxFile(val name: String, val mediaType: String)

@Serializable
data class OutboxItem(
    /** Also the request id, which lets DSH recognize a repeat. */
    val id: String,
    val text: String,
    val sessionId: String? = null,
    val workspaceId: String? = null,
    val timeZone: String? = null,
    val files: List<OutboxFile> = emptyList(),
    val createdAt: Long,
    /** Why DSH refused it. A refused prompt waits for the person to retry or discard it. */
    val error: String? = null,
)

class TooLargeException : Exception("Attachments are limited to 16 MB")

/** Prompts kept on disk until DSH accepts them. Each has a directory with its text and attachments. */
class Outbox(private val root: File) {
    private val lock = Mutex()
    private val state = MutableStateFlow(load())
    val items: StateFlow<List<OutboxItem>> = state

    suspend fun add(
        text: String,
        sessionId: String?,
        workspaceId: String?,
        timeZone: String?,
        createdAt: Long,
        attachments: List<Pair<OutboxFile, () -> InputStream>>,
    ): OutboxItem = withContext(Dispatchers.IO) {
        val item = OutboxItem(
            id = UUID.randomUUID().toString(),
            text = text,
            sessionId = sessionId,
            workspaceId = workspaceId,
            timeZone = timeZone,
            files = attachments.map { it.first },
            createdAt = createdAt,
        )
        val dir = root.resolve(item.id)
        try {
            check(dir.mkdirs()) { "could not create ${dir.name}" }
            var left = MAX_BYTES
            attachments.forEachIndexed { index, (_, open) ->
                open().use { input ->
                    dir.resolve("$index").outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            left -= count
                            if (left < 0) throw TooLargeException()
                            output.write(buffer, 0, count)
                        }
                    }
                }
            }
            lock.withLock { save(item) }
        } catch (error: Throwable) {
            dir.deleteRecursively()
            throw error
        }
        item
    }

    suspend fun request(item: OutboxItem): PromptRequest = withContext(Dispatchers.IO) {
        PromptRequest(
            requestId = item.id,
            text = item.text,
            sessionId = item.sessionId,
            workspaceId = item.workspaceId,
            clientTimeZone = item.timeZone,
            attachments = item.files.mapIndexed { index, file ->
                val bytes = root.resolve(item.id).resolve("$index").readBytes()
                PromptAttachment(file.name, file.mediaType, Base64.getEncoder().encodeToString(bytes))
            },
        )
    }

    suspend fun setError(id: String, error: String?) = withContext(Dispatchers.IO) {
        lock.withLock { state.value.find { it.id == id }?.let { save(it.copy(error = error)) } }
    }

    suspend fun remove(id: String) = withContext(Dispatchers.IO) {
        lock.withLock {
            // The item file goes first: without it, leftovers are never sent.
            root.resolve(id).resolve(ITEM).delete()
            root.resolve(id).deleteRecursively()
            state.value = state.value.filter { it.id != id }
        }
    }

    suspend fun clear() = withContext(Dispatchers.IO) {
        lock.withLock {
            root.deleteRecursively()
            state.value = emptyList()
        }
    }

    private fun save(item: OutboxItem) {
        val target = root.resolve(item.id).resolve(ITEM)
        val draft = root.resolve(item.id).resolve("$ITEM.tmp")
        draft.writeText(json.encodeToString(OutboxItem.serializer(), item))
        check(draft.renameTo(target)) { "could not save ${item.id}" }
        state.value = (state.value.filter { it.id != item.id } + item).sortedBy(OutboxItem::createdAt)
    }

    private fun load(): List<OutboxItem> = root.listFiles().orEmpty().mapNotNull { dir ->
        val file = dir.resolve(ITEM)
        if (!file.exists()) return@mapNotNull null
        try {
            json.decodeFromString(OutboxItem.serializer(), file.readText())
        } catch (_: SerializationException) {
            null
        }
    }.sortedBy(OutboxItem::createdAt)

    companion object {
        /** Base64 grows this by a third, which stays under the host's 24 MB request limit. */
        const val MAX_BYTES = 16L * 1024 * 1024
        private const val ITEM = "item.json"
    }
}
