package dev.haelp.dsh.ui

import android.Manifest
import android.app.Notification
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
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

sealed interface Screen {
    data object Sessions : Screen
    data object Settings : Screen
    data class Reader(val sessionId: String) : Screen
}

/** The native screens: pairing, sessions, offline transcripts, and settings. */
class HomeActivity : ComponentActivity() {
    private var screen by mutableStateOf<Screen>(Screen.Sessions)
    private var pairing by mutableStateOf(false)
    private var problem by mutableStateOf<String?>(null)

    private val notifications = registerForActivityResult(RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        savedInstanceState?.getString(SESSION)?.let { screen = Screen.Reader(it) }
        if (savedInstanceState?.getBoolean("settings") == true) screen = Screen.Settings
        if (savedInstanceState == null) handle(intent)
        setContent {
            val token by dsh.vault.token.collectAsStateWithLifecycle()
            DshTheme {
                if (token == null) {
                    PairScreen(pairing, problem, ::pair)
                    return@DshTheme
                }
                BackHandler(screen != Screen.Sessions) { screen = Screen.Sessions }
                when (val shown = screen) {
                    Screen.Sessions -> SessionsScreen(dsh, open = { screen = it })
                    Screen.Settings -> SettingsScreen(dsh, back = { screen = Screen.Sessions }, unpair = ::unpair, systemSettings = ::openSystemSettings)
                    is Screen.Reader -> ReaderScreen(dsh, shown.sessionId, back = { screen = Screen.Sessions })
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        (screen as? Screen.Reader)?.let { outState.putString(SESSION, it.sessionId) }
        outState.putBoolean("settings", screen == Screen.Settings)
    }

    private fun handle(intent: Intent) {
        val uri = intent.data
        when {
            uri != null && uri.scheme == packageName -> finishPairing(uri)
            intent.hasCategory(Notification.INTENT_CATEGORY_NOTIFICATION_PREFERENCES) -> screen = Screen.Settings
            else -> intent.getStringExtra(SESSION)?.let { screen = Screen.Reader(it) }
        }
    }

    /** Signing in happens in the browser, where the passkey is. */
    private fun pair() {
        problem = null
        val attempt = Pairing.start()
        dsh.store.pairing = attempt
        CustomTabsIntent.Builder().build().launchUrl(this, dsh.api.pairingUrl(attempt, Build.MODEL).toUri())
    }

    private fun finishPairing(uri: Uri) {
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
            }
            pairing = false
        }
    }

    private suspend fun onPaired() {
        dsh.notifier.clearAll()
        if (Build.VERSION.SDK_INT >= 33) notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        SyncWorker.schedule(this)
        OutboxWorker.enqueue(this)
        if (dsh.store.subscription != null) SubscribeWorker.enqueue(this)
        dsh.sync.refreshQuietly()
        dsh.store.summary.value?.vapidPublicKey?.let(dsh.push::register)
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
        screen = Screen.Sessions
        dev.haelp.dsh.widget.updateSurfaces(dsh)
    }

    private fun openSystemSettings() =
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))

    companion object {
        const val SESSION = "session"
    }
}
