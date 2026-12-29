package dev.haelp.dsh.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

val json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = false
}

@Serializable
data class Todos(val done: Int, val total: Int)

@Serializable
data class RunningSession(
    val sessionId: String,
    val label: String,
    val startedAt: Long,
    val step: Int = 0,
    val activity: String? = null,
    val todos: Todos? = null,
    val paused: Boolean = false,
)

@Serializable
data class QuestionOption(val label: String, val description: String? = null)

@Serializable
data class Question(
    val id: String,
    val question: String,
    val header: String? = null,
    val options: List<QuestionOption> = emptyList(),
    val multiSelect: Boolean = false,
)

@Serializable
enum class Kind {
    @SerialName("approval") Approval,
    @SerialName("plan") Plan,
    @SerialName("question") Question,
    @SerialName("completed") Completed,
    @SerialName("failed") Failed,
}

/** A request waiting on a person. */
@Serializable
data class Interaction(
    val id: String,
    val kind: Kind,
    val sessionId: String,
    val label: String,
    val tool: String? = null,
    val reason: String? = null,
    val detail: String? = null,
    val detailTruncated: Boolean = false,
    val questions: List<Question> = emptyList(),
    val at: Long = 0,
) {
    /** Whether what is held here is everything the person would be approving. */
    val complete: Boolean get() = detail != null && !detailTruncated
}

@Serializable
data class RecentSession(
    val sessionId: String,
    val title: String,
    val workspaceId: String? = null,
    val updatedAt: Long,
    /** Log position. Unlike `updatedAt`, it moves with replies too. */
    val revision: Long? = null,
    val running: Boolean = false,
)

@Serializable
data class Workspace(val id: String, val title: String)

@Serializable
enum class Mode {
    @SerialName("off") Off,
    @SerialName("auto") Auto,
    @SerialName("always") Always;

    fun next(): Mode = entries[(ordinal + 1) % entries.size]
}

@Serializable
data class Summary(
    val at: Long,
    val running: List<RunningSession> = emptyList(),
    val pending: List<Interaction> = emptyList(),
    val recent: List<RecentSession> = emptyList(),
    val workspaces: List<Workspace> = emptyList(),
    val canPause: Boolean = false,
    val mode: Mode = Mode.Auto,
    val vapidPublicKey: String? = null,
)

@Serializable
data class TranscriptMessage(
    val seq: Long,
    val role: String,
    val text: String,
    val at: Long,
    val truncated: Boolean = false,
)

@Serializable
data class Transcript(
    val sessionId: String,
    val messages: List<TranscriptMessage> = emptyList(),
    val hasMore: Boolean = false,
    /** The session's revision just before this copy was fetched. */
    val revision: Long? = null,
)

@Serializable
data class AnswerItem(val id: String, val selected: List<String> = emptyList(), val custom: String? = null)

@Serializable
data class Answer(
    val id: String,
    val decision: String? = null,
    val text: String? = null,
    val answers: List<AnswerItem>? = null,
)

@Serializable
data class PushKeys(val p256dh: String, val auth: String)

@Serializable
data class PushSubscription(val endpoint: String, val keys: PushKeys)

@Serializable
data class PromptAttachment(val name: String, val mediaType: String, val data: String)

@Serializable
data class PromptRequest(
    val requestId: String,
    val text: String,
    val sessionId: String? = null,
    val workspaceId: String? = null,
    val clientTimeZone: String? = null,
    val attachments: List<PromptAttachment> = emptyList(),
)
