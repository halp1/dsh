package dev.haelp.dsh.widget

import android.app.PendingIntent
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import dev.haelp.dsh.R
import dev.haelp.dsh.data.Mode
import dev.haelp.dsh.data.Summary
import dev.haelp.dsh.dsh
import dev.haelp.dsh.ui.SetupActivity
import dev.haelp.dsh.ui.label
import java.io.IOException
import kotlinx.coroutines.launch

/** Shared handling: an unpaired phone opens the app, and a failed tap says so on the tile. */
abstract class StateTile : TileService() {
    protected abstract fun draw(tile: Tile, summary: Summary)

    protected abstract suspend fun tapped(summary: Summary)

    override fun onStartListening() = render()

    override fun onClick() {
        val summary = dsh.store.summary.value
        if (summary == null || dsh.vault.token.value == null) return openApp()
        val run = {
            dsh.scope.launch {
                try {
                    tapped(summary)
                    mainExecutor.execute { render() }
                } catch (_: IOException) {
                    mainExecutor.execute { render("Not reachable") }
                }
            }
            Unit
        }
        if (isLocked) unlockAndRun(run) else run()
    }

    private fun render(problem: String? = null) {
        val tile = qsTile ?: return
        val summary = dsh.store.summary.value
        if (summary == null || dsh.vault.token.value == null) {
            tile.state = Tile.STATE_INACTIVE
            tile.subtitle = "Not paired"
        } else {
            draw(tile, summary)
            if (problem != null) tile.subtitle = problem
        }
        tile.updateTile()
    }

    private fun openApp() {
        val intent = Intent(this, SetupActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE))
        } else {
            @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated")
            startActivityAndCollapse(intent)
        }
    }
}

/** Off, Auto, Always. */
class ModeTile : StateTile() {
    override fun draw(tile: Tile, summary: Summary) {
        tile.state = if (summary.mode == Mode.Off) Tile.STATE_INACTIVE else Tile.STATE_ACTIVE
        tile.subtitle = summary.mode.label
    }

    override suspend fun tapped(summary: Summary) = dsh.sync.setMode(summary.mode.next())
}

/** Holds every running session at its next step, or lets them all go on. */
class PauseTile : StateTile() {
    override fun draw(tile: Tile, summary: Summary) {
        val count = summary.running.size
        val paused = count > 0 && summary.running.all { it.paused }
        tile.state = when {
            !summary.canPause || count == 0 -> Tile.STATE_UNAVAILABLE
            paused -> Tile.STATE_ACTIVE
            else -> Tile.STATE_INACTIVE
        }
        tile.icon = Icon.createWithResource(this, if (paused) R.drawable.ic_play else R.drawable.ic_pause)
        tile.subtitle = when {
            count == 0 -> "Nothing running"
            paused -> "Paused"
            else -> "$count running"
        }
    }

    override suspend fun tapped(summary: Summary) {
        if (summary.running.isNotEmpty()) dsh.sync.pause(!summary.running.all { it.paused })
    }
}
