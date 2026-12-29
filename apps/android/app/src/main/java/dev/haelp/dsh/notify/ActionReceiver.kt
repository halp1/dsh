package dev.haelp.dsh.notify

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import dev.haelp.dsh.data.Answer
import dev.haelp.dsh.data.ApiException
import dev.haelp.dsh.dsh
import dev.haelp.dsh.work.SyncWorker
import java.io.IOException
import kotlinx.coroutines.launch

/** The buttons on notifications and the widget. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.dsh
        val id = intent.getStringExtra(ID)
        if (intent.action == DISMISS_LIVE) {
            app.store.liveDismissed = true
            return
        }
        val result = goAsync()
        app.scope.launch {
            try {
                when (intent.action) {
                    ANSWER -> {
                        val typed = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(REPLY)?.toString()?.trim()
                        val answered = app.sync.answer(Answer(id!!, decision = intent.getStringExtra(DECISION), text = typed?.ifEmpty { null }))
                        if (!answered) app.notifier.showProblem(id, "Already answered", "This request is no longer waiting")
                    }
                    STOP -> app.sync.stop(id!!)
                    PAUSE -> app.sync.pause(intent.getBooleanExtra(PAUSED, true))
                }
                SyncWorker.runSoon(app)
            } catch (error: IOException) {
                val reason = if (error is ApiException) error.message.orEmpty() else "DSH could not be reached"
                if (intent.action == ANSWER) app.notifier.showProblem(id!!, "Answer not sent", reason)
            } finally {
                result.finish()
            }
        }
    }

    companion object {
        const val REPLY = "reply"
        private const val ANSWER = "dev.haelp.dsh.ANSWER"
        private const val STOP = "dev.haelp.dsh.STOP"
        private const val PAUSE = "dev.haelp.dsh.PAUSE"
        private const val DISMISS_LIVE = "dev.haelp.dsh.DISMISS_LIVE"
        private const val ID = "id"
        private const val DECISION = "decision"
        private const val PAUSED = "paused"

        fun decide(context: Context, id: String, decision: String): PendingIntent =
            pending(context, intent(context, ANSWER).unique(id, decision).putExtra(ID, id).putExtra(DECISION, decision))

        /** Mutable, because the system adds the typed text. */
        fun reply(context: Context, id: String, decision: String?): PendingIntent = pending(
            context,
            intent(context, ANSWER).unique(id, "reply").putExtra(ID, id).putExtra(DECISION, decision),
            PendingIntent.FLAG_MUTABLE,
        )

        fun stop(context: Context, sessionId: String): PendingIntent =
            pending(context, intent(context, STOP).unique(sessionId, "stop").putExtra(ID, sessionId))

        fun pause(context: Context, paused: Boolean): PendingIntent = pending(context, pauseIntent(context, paused))

        fun pauseIntent(context: Context, paused: Boolean): Intent =
            intent(context, PAUSE).unique("pause", "$paused").putExtra(PAUSED, paused)

        fun dismissLive(context: Context): PendingIntent = pending(context, intent(context, DISMISS_LIVE))

        private fun intent(context: Context, action: String) = Intent(context, ActionReceiver::class.java).setAction(action)

        private fun pending(context: Context, intent: Intent, mutability: Int = PendingIntent.FLAG_IMMUTABLE): PendingIntent =
            PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutability)
    }
}
