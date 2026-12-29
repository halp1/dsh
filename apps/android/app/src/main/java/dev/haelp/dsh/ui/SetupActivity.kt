package dev.haelp.dsh.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import dev.haelp.dsh.data.ApiException
import dev.haelp.dsh.data.NotPairedException
import dev.haelp.dsh.data.Pairing
import dev.haelp.dsh.dsh
import dev.haelp.dsh.widget.updateSurfaces
import dev.haelp.dsh.work.OutboxWorker
import dev.haelp.dsh.work.SubscribeWorker
import dev.haelp.dsh.work.SyncWorker
import java.io.IOException
import kotlinx.coroutines.launch

fun describe(error: IOException): String = when (error) {
    is NotPairedException -> "Pair this phone again"
    is ApiException -> if (error.status in 502..504) "The Mac is not answering" else error.message.orEmpty()
    else -> "DSH could not be reached"
}

/** Pairs this phone, and holds its settings afterwards. Everything else is the web app. */
class SetupActivity : ComponentActivity() {
    private var pairing by mutableStateOf(false)
    private var problem by mutableStateOf<String?>(null)

    private val notifications = registerForActivityResult(RequestPermission()) { openWeb() }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) finishPairing(intent.data)
        setContent {
            val token by dsh.vault.token.collectAsStateWithLifecycle()
            DshTheme {
                if (token == null || pairing) PairScreen(pairing, problem, ::pair)
                else SettingsScreen(dsh, close = ::finish, unpair = ::unpair, systemSettings = ::openSystemSettings)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        finishPairing(intent.data)
    }

    /** Signing in happens in the browser, where the passkey is. */
    private fun pair() {
        problem = null
        val attempt = Pairing.start()
        dsh.store.pairing = attempt
        CustomTabsIntent.Builder().build().launchUrl(this, dsh.api.pairingUrl(attempt, Build.MODEL).toUri())
    }

    private fun finishPairing(uri: Uri?) {
        if (uri == null || uri.scheme != packageName) return
        // Any app can open this link. Only the attempt this app started has the matching state.
        val attempt = dsh.store.pairing?.takeIf { it.state == uri.getQueryParameter("state") } ?: return
        dsh.store.pairing = null
        val code = uri.getQueryParameter("code") ?: return
        pairing = true
        lifecycleScope.launch {
            try {
                dsh.api.redeem(code, attempt.verifier)
                onPaired()
            } catch (error: IOException) {
                problem = if (error is ApiException && error.status == 400) "That link expired" else describe(error)
                pairing = false
            }
        }
    }

    private fun onPaired() {
        val app = dsh
        app.notifier.clearAll()
        SyncWorker.schedule(app)
        OutboxWorker.enqueue(app)
        if (app.store.subscription != null) SubscribeWorker.enqueue(app)
        SyncWorker.runSoon(app)
        if (Build.VERSION.SDK_INT >= 33) notifications.launch(Manifest.permission.POST_NOTIFICATIONS) else openWeb()
    }

    private fun openWeb() {
        startActivity(LaunchActivity.web(this))
        finish()
    }

    /** @throws IOException when DSH did not confirm that the token is revoked. The phone stays paired. */
    private suspend fun unpair() {
        try {
            dsh.api.revoke()
        } catch (_: NotPairedException) {
            // Already revoked on the Mac.
        }
        SyncWorker.cancel(this)
        dsh.push.unregister()
        dsh.notifier.clearAll()
        dsh.outbox.clear()
        dsh.store.clear()
        dsh.vault.clear()
        updateSurfaces(dsh)
    }

    private fun openSystemSettings() =
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
}
