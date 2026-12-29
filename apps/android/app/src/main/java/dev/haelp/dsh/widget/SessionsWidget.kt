package dev.haelp.dsh.widget

import android.content.Context
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.appwidget.action.actionSendBroadcast
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.components.CircleIconButton
import androidx.glance.appwidget.components.Scaffold
import androidx.glance.appwidget.components.TitleBar
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import dev.haelp.dsh.R
import dev.haelp.dsh.data.Kind
import dev.haelp.dsh.data.Summary
import dev.haelp.dsh.dsh
import dev.haelp.dsh.notify.ActionReceiver
import dev.haelp.dsh.ui.DecisionActivity
import dev.haelp.dsh.ui.HomeActivity
import dev.haelp.dsh.ui.LaunchActivity
import dev.haelp.dsh.ui.PromptActivity

class SessionsWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = SessionsWidget()
}

private data class Line(val icon: Int, val title: String, val text: String, val urgent: Boolean, val open: Intent)

/** What waits on you, then what is running. */
class SessionsWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(DpSize(180.dp, 56.dp), DpSize(180.dp, 110.dp)))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val app = context.dsh
        provideContent {
            val summary by app.store.summary.collectAsState()
            val token by app.vault.token.collectAsState()
            GlanceTheme { Content(summary?.takeIf { token != null }) }
        }
    }
}

@Composable
private fun Content(summary: Summary?) {
    val context = LocalContext.current
    val home = actionStartActivity(Intent(context, HomeActivity::class.java))
    val lines = summary?.let { lines(context, it) }.orEmpty()
    val heading = when {
        summary == null -> "Not paired"
        summary.pending.isNotEmpty() -> "${summary.pending.size} waiting on you"
        summary.running.isNotEmpty() -> "${summary.running.size} running"
        else -> "Nothing running"
    }
    if (LocalSize.current.height < 100.dp) {
        Row(
            GlanceModifier.fillMaxSize().appWidgetBackground().background(GlanceTheme.colors.widgetBackground).cornerRadius(24.dp).padding(horizontal = 16.dp).clickable(home),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Image(ImageProvider(R.drawable.ic_dsh), null, GlanceModifier.size(24.dp), colorFilter = ColorFilter.tint(GlanceTheme.colors.primary))
            Spacer(GlanceModifier.width(12.dp))
            Text(heading, GlanceModifier.defaultWeight(), style = titleStyle(), maxLines = 1)
            Buttons(summary)
        }
        return
    }
    Scaffold(
        titleBar = {
            TitleBar(ImageProvider(R.drawable.ic_dsh), heading, modifier = GlanceModifier.clickable(home), actions = { Buttons(summary) })
        },
        horizontalPadding = 8.dp,
    ) {
        if (lines.isEmpty()) {
            Box(GlanceModifier.fillMaxSize().clickable(home)) {}
        } else {
            LazyColumn(GlanceModifier.fillMaxSize()) {
                items(lines) { LineRow(it, actionStartActivity(it.open)) }
            }
        }
    }
}

@Composable
private fun Buttons(summary: Summary?) {
    if (summary == null) return
    val context = LocalContext.current
    if (summary.canPause && summary.running.isNotEmpty()) {
        val paused = summary.running.all { it.paused }
        IconAction(
            if (paused) R.drawable.ic_play else R.drawable.ic_pause,
            if (paused) "Resume all" else "Pause all",
            actionSendBroadcast(ActionReceiver.pauseIntent(context, !paused)),
        )
    }
    IconAction(R.drawable.ic_add, "New prompt", actionStartActivity(Intent(context, PromptActivity::class.java)))
}

@Composable
private fun IconAction(icon: Int, label: String, action: Action) = CircleIconButton(
    imageProvider = ImageProvider(icon),
    contentDescription = label,
    onClick = action,
    backgroundColor = null,
    contentColor = GlanceTheme.colors.onSurface,
)

@Composable
private fun LineRow(line: Line, open: Action) {
    Row(
        GlanceModifier.fillMaxWidth().height(52.dp).padding(horizontal = 8.dp).clickable(open),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val tint = if (line.urgent) GlanceTheme.colors.primary else GlanceTheme.colors.onSurfaceVariant
        Image(ImageProvider(line.icon), null, GlanceModifier.size(20.dp), colorFilter = ColorFilter.tint(tint))
        Spacer(GlanceModifier.width(12.dp))
        Column(GlanceModifier.defaultWeight()) {
            Text(line.title, style = titleStyle(), maxLines = 1)
            Text(line.text, style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 12.sp), maxLines = 1)
        }
    }
}

@Composable
private fun titleStyle() = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 14.sp, fontWeight = FontWeight.Medium)

private fun lines(context: Context, summary: Summary): List<Line> = summary.pending.map {
    val text = when (it.kind) {
        Kind.Plan -> "Plan ready for review"
        Kind.Question -> it.questions.firstOrNull()?.question ?: "Question"
        else -> "Allow ${it.tool ?: "this"}?"
    }
    Line(R.drawable.ic_bell, it.label, text, true, DecisionActivity.intent(context, it.id))
} + summary.running.map {
    val progress = it.todos?.let { todos -> "${todos.done}/${todos.total}  " }.orEmpty()
    val text = if (it.paused) "Paused" else progress + (it.activity ?: "Working")
    Line(if (it.paused) R.drawable.ic_pause else R.drawable.ic_play, it.label, text, false, LaunchActivity.session(context, it.sessionId))
}
