package dev.haelp.dsh.notify

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import dev.haelp.dsh.DshApp
import dev.haelp.dsh.R
import dev.haelp.dsh.data.Interaction
import dev.haelp.dsh.data.Kind
import dev.haelp.dsh.data.OutboxItem
import dev.haelp.dsh.data.RunningSession
import dev.haelp.dsh.data.Summary
import dev.haelp.dsh.push.PushMessage
import dev.haelp.dsh.ui.DecisionActivity
import dev.haelp.dsh.ui.LaunchActivity
import dev.haelp.dsh.ui.SetupActivity

private const val LIVE_ID = 1
private const val STATUS_ID = 2
private const val ENDED_SUMMARY_ID = 4
private const val ENDED_GROUP = "ended"

/** A live status older than this has stopped being live. The host repeats it every five minutes. */
private const val LIVE_TIMEOUT_MS = 12 * 60 * 1000L

class Notifier(private val app: DshApp) {
    private val manager = NotificationManagerCompat.from(app)

    fun createChannels() {
        val system = app.getSystemService(NotificationManager::class.java)
        fun channel(id: String, name: String, importance: Int, configure: NotificationChannel.() -> Unit = {}) =
            NotificationChannel(id, name, importance).apply(configure)
        system.createNotificationChannels(
            listOf(
                channel(REQUESTS, "Approvals and questions", NotificationManager.IMPORTANCE_HIGH) {
                    lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                },
                channel(FAILED, "Failures", NotificationManager.IMPORTANCE_DEFAULT),
                channel(FINISHED, "Finished turns", NotificationManager.IMPORTANCE_LOW),
                channel(LIVE, "Live status", NotificationManager.IMPORTANCE_LOW) { setShowBadge(false) },
                channel(HOST, "Connection", NotificationManager.IMPORTANCE_DEFAULT),
            ),
        )
    }

    fun show(push: PushMessage) {
        when (push) {
            is PushMessage.Event -> push.request?.let { showRequest(it, push.quiet) } ?: showEnd(push)
            is PushMessage.Clear -> {
                push.interactionId?.let {
                    app.store.rememberSettled(it)
                    cancelRequest(it)
                }
                push.sessionId?.let(::cancelEnd)
            }
            is PushMessage.Status -> showLive(push.running, push.more)
            is PushMessage.Offline -> {
                manager.cancel(LIVE_ID)
                post(null, STATUS_ID, base(HOST, "Mac went offline", if (push.count == 1) "1 session was running" else "${push.count} sessions were running"))
            }
            PushMessage.Test -> post("test", STATUS_ID, base(FINISHED, "DSH", "Notifications are working."))
        }
    }

    fun cancelRequest(id: String) = manager.cancel(id, REQUEST_ID)

    /** Drop notifications for requests the host no longer lists. */
    fun reconcile(summary: Summary) {
        val waiting = summary.pending.mapTo(HashSet()) { it.id }
        for (shown in manager.activeNotifications) {
            // One that arrived while the summary was being fetched is newer than the summary.
            if (shown.id == REQUEST_ID && shown.tag !in waiting && shown.notification.`when` < summary.at) manager.cancel(shown.tag, shown.id)
        }
        if (summary.running.isEmpty()) {
            manager.cancel(LIVE_ID)
            app.store.liveDismissed = false
        }
    }

    fun showRequest(request: Interaction, quiet: Boolean = false) {
        if (app.store.wasSettled(request.id)) return
        val heading = when (request.kind) {
            Kind.Plan -> "Plan ready for review"
            Kind.Question -> request.questions.firstOrNull()?.question ?: "Question"
            else -> "Allow ${request.tool ?: "this"}?"
        }
        val body = listOfNotNull(request.reason, request.detail).joinToString("\n\n").ifEmpty { heading }
        val builder = base(REQUESTS, request.label, heading, sessionIntent(request.sessionId))
            .setStyle(NotificationCompat.BigTextStyle().setBigContentTitle(request.label).setSummaryText(heading).bigText(body))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setWhen(if (request.at > 0) request.at else System.currentTimeMillis())
            .setSilent(quiet)
            // Opening the session does not answer it. The host withdraws this once something does.
            .setAutoCancel(false)
            // The lock screen says that something waits, never what.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(base(REQUESTS, "DSH", if (request.kind == Kind.Question) "Question" else "Approval needed").build())
        when (request.kind) {
            Kind.Approval, Kind.Plan -> {
                builder.addAction(R.drawable.ic_check, "Approve", approveIntent(request))
                builder.addAction(authenticated(R.drawable.ic_close, "Deny", ActionReceiver.decide(app, request.id, "deny")).build())
                if (request.kind == Kind.Plan) builder.addAction(reply(request.id, "Ask for changes", "deny"))
            }
            else -> if (request.questions.size == 1) builder.addAction(reply(request.id, "Answer", null))
        }
        post(request.id, REQUEST_ID, builder)
    }

    fun showProblem(requestId: String, title: String, text: String) {
        val session = app.store.summary.value?.pending?.find { it.id == requestId }?.sessionId
        post(requestId, REQUEST_ID, base(REQUESTS, title, text, session?.let(::sessionIntent) ?: webIntent()).setSilent(true))
    }

    fun showUnpaired() = post("unpaired", STATUS_ID, base(HOST, "Pair this phone again", "DSH no longer accepts it", setupIntent()).setOnlyAlertOnce(true))

    fun showRefused(item: OutboxItem) =
        post(item.id, STATUS_ID, base(HOST, "Prompt not sent", item.error ?: item.text, setupIntent()))

    fun clearAll() = manager.cancelAll()

    private fun showEnd(push: PushMessage.Event) {
        val failed = push.kind == Kind.Failed
        val builder = base(if (failed) FAILED else FINISHED, push.title, push.body, sessionIntent(push.sessionId))
            .setStyle(NotificationCompat.BigTextStyle().bigText(push.body))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        if (failed) return post(push.sessionId, STATUS_ID, builder)
        // Without a group of their own, Android folds these together with the live status and hides its buttons.
        post(push.sessionId, STATUS_ID, builder.setGroup(ENDED_GROUP))
        post(null, ENDED_SUMMARY_ID, base(FINISHED, "Finished turns", "").setGroup(ENDED_GROUP).setGroupSummary(true))
    }

    private fun cancelEnd(sessionId: String) {
        manager.cancel(sessionId, STATUS_ID)
        val left = manager.activeNotifications.any {
            it.notification.group == ENDED_GROUP && it.id != ENDED_SUMMARY_ID && it.tag != sessionId
        }
        if (!left) manager.cancel(ENDED_SUMMARY_ID)
    }

    private fun showLive(running: List<RunningSession>, more: Int) {
        val session = running.firstOrNull()
        if (session == null) {
            manager.cancel(LIVE_ID)
            app.store.liveDismissed = false
            return
        }
        if (!app.store.liveStatus || app.store.liveDismissed) return
        val count = running.size + more
        val todos = session.todos?.takeIf { count == 1 }
        val paused = running.all { it.paused }
        val title = if (count == 1) session.label else "$count sessions running"
        val text = when {
            paused -> "Paused"
            count == 1 -> session.activity ?: "Working"
            else -> running.joinToString(", ") { it.label }
        }
        val style = NotificationCompat.ProgressStyle()
        if (todos == null) {
            style.setProgressIndeterminate(!paused)
        } else {
            style.setProgressSegments(List(todos.total) { NotificationCompat.ProgressStyle.Segment(1) }).setProgress(todos.done)
        }
        val builder = base(LIVE, title, text, if (count == 1) sessionIntent(session.sessionId) else webIntent())
            .setStyle(style)
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setRequestPromotedOngoing(true)
            .setShortCriticalText(todos?.let { "${it.done}/${it.total}" } ?: if (paused) "Paused" else "$count")
            .setWhen(running.minOf { it.startedAt })
            .setUsesChronometer(!paused)
            .setShowWhen(!paused)
            .setTimeoutAfter(LIVE_TIMEOUT_MS)
            .setDeleteIntent(ActionReceiver.dismissLive(app))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        if (app.store.summary.value?.canPause == true) {
            val icon = if (paused) R.drawable.ic_play else R.drawable.ic_pause
            builder.addAction(authenticated(icon, if (paused) "Resume" else "Pause", ActionReceiver.pause(app, !paused)).build())
        }
        if (count == 1) {
            builder.addAction(authenticated(R.drawable.ic_stop, "Stop", ActionReceiver.stop(app, session.sessionId)).build())
        }
        post(null, LIVE_ID, builder)
    }

    private fun base(channel: String, title: String, text: String, open: PendingIntent = webIntent()) =
        NotificationCompat.Builder(app, channel)
            .setSmallIcon(R.drawable.ic_dsh)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(open)
            .setAutoCancel(true)

    /** Approving goes through a screen that shows the whole request, or that asks for a fingerprint. */
    private fun approveIntent(request: Interaction): PendingIntent =
        if (request.complete && !app.store.confirmApprovals) ActionReceiver.decide(app, request.id, "approve")
        else decisionIntent(request.id)

    private fun authenticated(icon: Int, title: String, intent: PendingIntent) =
        NotificationCompat.Action.Builder(icon, title, intent).setAuthenticationRequired(true).setShowsUserInterface(false)

    private fun reply(id: String, title: String, decision: String?): NotificationCompat.Action =
        authenticated(R.drawable.ic_send, title, ActionReceiver.reply(app, id, decision))
            .addRemoteInput(RemoteInput.Builder(ActionReceiver.REPLY).setLabel(title).build())
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .build()

    private fun decisionIntent(id: String): PendingIntent = activity(DecisionActivity.intent(app, id))

    private fun sessionIntent(id: String): PendingIntent = activity(LaunchActivity.session(app, id))

    private fun webIntent(): PendingIntent = activity(LaunchActivity.web(app))

    private fun setupIntent(): PendingIntent = activity(Intent(app, SetupActivity::class.java))

    private fun activity(intent: Intent): PendingIntent =
        PendingIntent.getActivity(app, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun post(tag: String?, id: Int, builder: NotificationCompat.Builder) {
        val allowed = ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (allowed || android.os.Build.VERSION.SDK_INT < 33) manager.notify(tag, id, builder.build())
    }

    companion object {
        const val REQUEST_ID = 3
        const val REQUESTS = "requests"
        const val FAILED = "failed"
        const val FINISHED = "finished"
        const val LIVE = "live"
        const val HOST = "host"
    }
}

/** Distinguishes otherwise equal PendingIntents, which ignore extras when compared. */
internal fun Intent.unique(vararg parts: String): Intent = setData(Uri.fromParts("dsh", parts.joinToString("/"), null))
