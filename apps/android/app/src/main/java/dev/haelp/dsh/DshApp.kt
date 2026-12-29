package dev.haelp.dsh

import android.app.Application
import android.content.Context
import dev.haelp.dsh.data.Api
import dev.haelp.dsh.data.Outbox
import dev.haelp.dsh.data.Store
import dev.haelp.dsh.data.Vault
import dev.haelp.dsh.notify.Notifier
import dev.haelp.dsh.push.PushRegistration
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

class DshApp : Application() {
    /** Outlives any one screen. For work that must finish once started. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val vault by lazy { Vault(this) }
    val store by lazy { Store(this) }
    val api by lazy { Api(BuildConfig.ORIGIN, vault) }
    val outbox by lazy { Outbox(filesDir.resolve("outbox")) }
    val notifier by lazy { Notifier(this) }
    val push by lazy { PushRegistration(this) }
    val sync by lazy { Sync(this) }

    override fun onCreate() {
        super.onCreate()
        notifier.createChannels()
    }
}

val Context.dsh: DshApp get() = applicationContext as DshApp
