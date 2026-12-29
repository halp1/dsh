package dev.haelp.dsh.widget

import android.content.ComponentName
import android.content.Context
import android.service.quicksettings.TileService
import androidx.glance.appwidget.updateAll

/** Redraw everything outside the app that shows session state. */
suspend fun updateSurfaces(context: Context) {
    SessionsWidget().updateAll(context)
    for (tile in listOf(ModeTile::class.java, PauseTile::class.java)) {
        TileService.requestListeningState(context, ComponentName(context, tile))
    }
}
