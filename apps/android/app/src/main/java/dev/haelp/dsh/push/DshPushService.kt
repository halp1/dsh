package dev.haelp.dsh.push

import dev.haelp.dsh.data.PushKeys
import dev.haelp.dsh.data.PushSubscription
import dev.haelp.dsh.dsh
import dev.haelp.dsh.work.SyncWorker
import dev.haelp.dsh.widget.updateSurfaces
import kotlinx.coroutines.launch
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage as RawMessage

class DshPushService : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val keys = endpoint.pubKeySet ?: return
        dsh.push.onEndpoint(PushSubscription(endpoint.url, PushKeys(p256dh = keys.pubKey, auth = keys.auth)))
    }

    override fun onMessage(message: RawMessage, instance: String) {
        // Only the host holds the keys that make a message decryptable.
        if (!message.decrypted) return
        val app = dsh
        if (app.vault.token.value == null) return
        val push = PushMessage.parse(message.content) ?: return
        app.notifier.show(push)
        when (push) {
            is PushMessage.Event -> {
                push.request?.let { request ->
                    app.store.patchSummary { it.copy(pending = it.pending.filter { p -> p.id != request.id } + request) }
                }
                SyncWorker.runSoon(app)
            }
            is PushMessage.Clear -> app.store.patchSummary { summary ->
                summary.copy(pending = summary.pending.filter { it.id != push.interactionId })
            }
            is PushMessage.Status -> if (push.more == 0) app.store.patchSummary { it.copy(running = push.running) }
            is PushMessage.Offline -> app.store.setReachable(false)
            PushMessage.Test -> Unit
        }
        app.scope.launch { updateSurfaces(app) }
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) = dsh.push.onFailed(reason)

    override fun onUnregistered(instance: String) = dsh.push.onUnregistered()
}
