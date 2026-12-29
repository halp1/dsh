package dev.haelp.dsh

import dev.haelp.dsh.data.Answer
import dev.haelp.dsh.data.Mode
import dev.haelp.dsh.data.NotPairedException
import dev.haelp.dsh.data.Summary
import dev.haelp.dsh.data.Transcript
import dev.haelp.dsh.widget.updateSurfaces
import java.io.IOException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private const val PREFETCHED = 10

/** Keeps the cached state, the notifications, and the home screen in step with the host. */
class Sync(private val app: DshApp) {
    private val lock = Mutex()

    /** @throws IOException when DSH cannot be reached. The cached state stays. */
    suspend fun refresh(): Summary = lock.withLock {
        val summary = track { app.api.summary() }
        app.store.saveSummary(summary)
        app.notifier.reconcile(summary)
        updateSurfaces(app)
        summary
    }

    suspend fun refreshQuietly() {
        try {
            refresh()
        } catch (_: IOException) {
            // Screens show the cached state and that it is not current.
        }
    }

    /** Fetch a session unless the cached copy is already at `revision`. */
    suspend fun transcript(sessionId: String, revision: Long?): Transcript {
        app.store.transcript(sessionId)?.takeIf { revision != null && it.revision == revision }?.let { return it }
        return track { app.api.transcript(sessionId) }.copy(revision = revision).also { app.store.saveTranscript(it) }
    }

    /** Store the latest sessions for reading offline. */
    suspend fun prefetch(summary: Summary) {
        for (session in summary.recent.take(PREFETCHED)) transcript(session.sessionId, session.revision)
    }

    /** @return false when the request was already settled elsewhere. */
    suspend fun answer(answer: Answer): Boolean {
        val answered = track { app.api.answer(answer) }
        app.store.rememberSettled(answer.id)
        app.notifier.cancelRequest(answer.id)
        app.store.patchSummary { summary -> summary.copy(pending = summary.pending.filter { it.id != answer.id }) }
        updateSurfaces(app)
        return answered
    }

    suspend fun stop(sessionId: String) {
        track { app.api.stop(sessionId) }
        app.store.patchSummary { summary -> summary.copy(running = summary.running.filter { it.sessionId != sessionId }) }
        updateSurfaces(app)
    }

    suspend fun pause(paused: Boolean, sessionId: String? = null) {
        track { app.api.pause(paused, sessionId) }
        app.store.patchSummary { summary ->
            summary.copy(running = summary.running.map {
                if (sessionId == null || it.sessionId == sessionId) it.copy(paused = paused) else it
            })
        }
        updateSurfaces(app)
    }

    suspend fun setMode(mode: Mode) {
        track { app.api.setMode(mode) }
        app.store.patchSummary { it.copy(mode = mode) }
        updateSurfaces(app)
    }

    private suspend fun <T> track(call: suspend () -> T): T = try {
        call().also { app.store.setReachable(true) }
    } catch (error: NotPairedException) {
        app.notifier.showUnpaired()
        throw error
    } catch (error: dev.haelp.dsh.data.ApiException) {
        // A gateway error means the tunnel answered but the Mac did not.
        app.store.setReachable(error.status < 500)
        throw error
    } catch (error: IOException) {
        app.store.setReachable(false)
        throw error
    }
}
