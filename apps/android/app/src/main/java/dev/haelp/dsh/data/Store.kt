package dev.haelp.dsh.data

import android.content.Context
import android.util.AtomicFile
import androidx.core.content.edit
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer

private const val KEPT_TRANSCRIPTS = 30

/** The last known state of the host, readable offline, and this phone's settings. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val summaryFile = AtomicFile(context.filesDir.resolve("summary.json"))
    private val transcripts = context.filesDir.resolve("transcripts")

    private val summaryState = MutableStateFlow(readSummary())
    val summary: StateFlow<Summary?> = summaryState

    private val reachableState = MutableStateFlow(true)

    /** Whether the last attempt to reach DSH got through. */
    val reachable: StateFlow<Boolean> = reachableState

    fun setReachable(value: Boolean) { reachableState.value = value }

    var confirmApprovals: Boolean
        get() = prefs.getBoolean("confirmApprovals", true)
        set(value) = prefs.edit { putBoolean("confirmApprovals", value) }

    var liveStatus: Boolean
        get() = prefs.getBoolean("liveStatus", true)
        set(value) = prefs.edit { putBoolean("liveStatus", value) }

    /** The live status was swiped away. It stays away until everything has stopped once. */
    var liveDismissed: Boolean
        get() = prefs.getBoolean("liveDismissed", false)
        set(value) = prefs.edit { putBoolean("liveDismissed", value) }

    var lastWorkspace: String?
        get() = prefs.getString("lastWorkspace", null)
        set(value) = prefs.edit { putString("lastWorkspace", value) }

    var pairing: Pairing?
        get() = prefs.getString("pairing", null)?.let { json.decodeFromString(it) }
        set(value) = prefs.edit(commit = true) {
            putString("pairing", value?.let { json.encodeToString(Pairing.serializer(), it) })
        }

    var subscription: PushSubscription?
        get() = prefs.getString("subscription", null)?.let { json.decodeFromString(it) }
        set(value) = prefs.edit(commit = true) {
            putString("subscription", value?.let { json.encodeToString(PushSubscription.serializer(), it) })
        }

    /** The subscription DSH last accepted. */
    var registeredEndpoint: String?
        get() = prefs.getString("registeredEndpoint", null)
        set(value) = prefs.edit(commit = true) { putString("registeredEndpoint", value) }

    /** Requests withdrawn recently, for a withdrawal that overtakes its own request. */
    fun rememberSettled(id: String) = synchronized(this) {
        val ids = settled().filter { it != id }.takeLast(49) + id
        prefs.edit(commit = true) { putString("settled", json.encodeToString(ListSerializer(STRING), ids)) }
    }

    fun wasSettled(id: String): Boolean = id in settled()

    private fun settled(): List<String> =
        prefs.getString("settled", null)?.let { json.decodeFromString(ListSerializer(STRING), it) } ?: emptyList()

    @Synchronized
    fun saveSummary(summary: Summary) {
        // Two overlapping refreshes can finish out of order.
        if (summary.at < (summaryState.value?.at ?: 0)) return
        summaryFile.write(json.encodeToString(Summary.serializer(), summary))
        summaryState.value = summary
    }

    /** Reflect a pushed or just requested change before the next refresh confirms it. */
    fun patchSummary(change: (Summary) -> Summary) = summaryState.update { it?.let(change) }

    suspend fun transcript(sessionId: String): Transcript? = withContext(Dispatchers.IO) {
        readJson(fileOf(sessionId)) { json.decodeFromString(Transcript.serializer(), it) }
    }

    suspend fun saveTranscript(transcript: Transcript) = withContext(Dispatchers.IO) {
        transcripts.mkdirs()
        fileOf(transcript.sessionId).write(json.encodeToString(Transcript.serializer(), transcript))
        transcripts.listFiles().orEmpty().sortedByDescending(File::lastModified).drop(KEPT_TRANSCRIPTS).forEach(File::delete)
    }

    fun clear() {
        prefs.edit(commit = true) { clear() }
        summaryFile.delete()
        transcripts.deleteRecursively()
        summaryState.value = null
    }

    private fun fileOf(sessionId: String): AtomicFile =
        AtomicFile(transcripts.resolve(sessionId.replace(Regex("[^A-Za-z0-9_-]"), "_") + ".json"))

    private fun readSummary(): Summary? = readJson(summaryFile) { json.decodeFromString(Summary.serializer(), it) }

    private companion object {
        val STRING = kotlinx.serialization.serializer<String>()
    }
}

private fun <T> readJson(file: AtomicFile, decode: (String) -> T): T? = try {
    decode(file.readFully().decodeToString())
} catch (_: FileNotFoundException) {
    null
} catch (_: SerializationException) {
    null
}

private fun AtomicFile.write(text: String) {
    val out = startWrite()
    try {
        out.write(text.toByteArray())
        finishWrite(out)
    } catch (error: IOException) {
        failWrite(out)
        throw error
    }
}
