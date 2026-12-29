package dev.haelp.dsh.ui

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.trusted.TrustedWebActivityIntentBuilder
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.google.androidbrowserhelper.trusted.TwaLauncher
import dev.haelp.dsh.BuildConfig
import dev.haelp.dsh.R
import dev.haelp.dsh.dsh
import dev.haelp.dsh.work.SyncWorker
import kotlinx.coroutines.launch

/** Opens the web app in Chrome's engine, without browser controls once the origin is verified. */
class LaunchActivity : ComponentActivity() {
    private var launcher: TwaLauncher? = null
    private var opened = false

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen().setKeepOnScreenCondition { !opened }
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return finish()
        if (dsh.vault.token.value == null) {
            opened = true
            startActivity(Intent(this, SetupActivity::class.java))
            return finish()
        }
        openWeb()
        // Catches up on anything pushes missed, and repairs a dead push subscription.
        SyncWorker.runSoon(this)
    }

    /** Reached by going back out of the web app. */
    override fun onRestart() {
        super.onRestart()
        finish()
    }

    override fun onStop() {
        super.onStop()
        if (opened) finish()
    }

    override fun onDestroy() {
        launcher?.destroy()
        super.onDestroy()
    }

    private fun openWeb() {
        val target = intent.data?.takeIf { "${it.scheme}://${it.authority}" == BuildConfig.ORIGIN } ?: BuildConfig.ORIGIN.toUri()
        val dark = CustomTabColorSchemeParams.Builder()
            .setToolbarColor(0xFF151517.toInt())
            .setNavigationBarColor(0xFF151517.toInt())
            .build()
        val color = ContextCompat.getColor(this, R.color.launch_background)
        val params = CustomTabColorSchemeParams.Builder().setToolbarColor(color).setNavigationBarColor(color).build()
        val builder = TrustedWebActivityIntentBuilder(target)
            .setDefaultColorSchemeParams(params)
            .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_DARK, dark)
        launcher = TwaLauncher(this).also {
            it.launch(builder, null, null, { opened = true }, TwaLauncher.CCT_FALLBACK_STRATEGY)
        }
    }

    companion object {
        private const val SESSION_PARAM = "notify-session"

        fun session(context: Context, id: String): Intent = Intent(context, LaunchActivity::class.java)
            .setData(BuildConfig.ORIGIN.toUri().buildUpon().path("/").appendQueryParameter(SESSION_PARAM, id).build())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        fun web(context: Context): Intent = Intent(context, LaunchActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
