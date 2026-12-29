package dev.haelp.dsh.push

import android.os.Build
import dev.haelp.dsh.DshApp
import dev.haelp.dsh.data.PushSubscription
import dev.haelp.dsh.data.Summary
import dev.haelp.dsh.work.SubscribeWorker
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.UnifiedPush

/**
 * Subscribes this phone to the host's Web Push messages. Google's push service
 * delivers them without a Firebase project, because the host signs each one.
 * A phone without Play Services uses an installed UnifiedPush distributor.
 */
class PushRegistration(private val app: DshApp) {
    private val problem = MutableStateFlow<String?>(null)

    /** Why pushes cannot arrive, if they cannot. */
    val error: StateFlow<String?> = problem

    /**
     * Register, or register afresh when DSH dropped this phone because the push
     * service called its endpoint dead. Google can hand out a dead endpoint
     * after a reinstall, and keeps answering with it until it is given up.
     */
    fun ensure(summary: Summary) {
        val key = summary.vapidPublicKey ?: return
        val id = app.store.pushDeviceId
        val dropped = id != null && summary.devices != null && summary.devices.none { it.id == id }
        if (dropped) {
            UnifiedPush.unregister(app)
            onUnregistered()
        }
        register(key)
    }

    /** Safe to repeat. The distributor answers with the current endpoint. */
    private fun register(vapidPublicKey: String) {
        val available = UnifiedPush.getDistributors(app)
        val chosen = app.packageName.takeIf { it in available }
            ?: UnifiedPush.getAckDistributor(app)?.takeIf { it in available }
            ?: available.firstOrNull()
        if (chosen == null) {
            problem.value = "No push service on this phone"
            return
        }
        UnifiedPush.saveDistributor(app, chosen)
        UnifiedPush.register(app, vapid = vapidPublicKey)
    }

    fun onEndpoint(subscription: PushSubscription) {
        problem.value = null
        app.store.subscription = subscription
        SubscribeWorker.enqueue(app)
    }

    fun onFailed(reason: FailedReason) {
        problem.value = when (reason) {
            FailedReason.NETWORK -> "The push service could not be reached"
            FailedReason.ACTION_REQUIRED -> "The push service needs attention"
            FailedReason.VAPID_REQUIRED, FailedReason.INTERNAL_ERROR -> "The push service refused this phone"
        }
    }

    fun onUnregistered() {
        app.store.subscription = null
        app.store.registeredEndpoint = null
        app.store.pushDeviceId = null
    }

    /** Hand the current endpoint to the host. */
    suspend fun upload() {
        val subscription = app.store.subscription ?: return
        app.store.pushDeviceId = app.api.subscribe(
            subscription,
            label = "${Build.MODEL} app",
            live = app.store.liveStatus,
            replaces = app.store.registeredEndpoint?.takeIf { it != subscription.endpoint },
        )
        app.store.registeredEndpoint = subscription.endpoint
    }

    fun unregister() {
        UnifiedPush.unregister(app)
        problem.value = null
    }
}
