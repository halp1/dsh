package dev.haelp.dsh.push

import dev.haelp.dsh.data.Interaction
import dev.haelp.dsh.data.Kind
import dev.haelp.dsh.data.Question
import dev.haelp.dsh.data.RunningSession
import dev.haelp.dsh.data.json
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

/** What the host pushes. The `type` field selects the class. */
@Serializable
sealed interface PushMessage {
    @Serializable
    @SerialName("event")
    data class Event(
        val kind: Kind,
        val sessionId: String,
        val title: String,
        val body: String,
        val at: Long,
        /** Part of a burst that already alerted. */
        val quiet: Boolean = false,
        val interaction: Request? = null,
    ) : PushMessage {
        val request: Interaction?
            get() = interaction?.run { Interaction(id, kind, sessionId, title, tool, reason, detail, detailTruncated, questions, at) }
    }

    @Serializable
    data class Request(
        val id: String,
        val tool: String? = null,
        val reason: String? = null,
        val detail: String? = null,
        val detailTruncated: Boolean = false,
        val questions: List<Question> = emptyList(),
    )

    @Serializable
    @SerialName("clear")
    data class Clear(val interactionId: String? = null, val sessionId: String? = null) : PushMessage

    @Serializable
    @SerialName("status")
    data class Status(val at: Long, val running: List<RunningSession>, val more: Int = 0) : PushMessage

    @Serializable
    @SerialName("offline")
    data class Offline(val count: Int) : PushMessage

    @Serializable
    @SerialName("test")
    data object Test : PushMessage

    companion object {
        /** @return null for a message this version does not know. */
        fun parse(bytes: ByteArray): PushMessage? = try {
            json.decodeFromString<PushMessage>(bytes.decodeToString())
        } catch (_: SerializationException) {
            null
        }
    }
}
