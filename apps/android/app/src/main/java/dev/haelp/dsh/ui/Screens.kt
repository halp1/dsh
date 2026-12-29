package dev.haelp.dsh.ui

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.haelp.dsh.DshApp
import dev.haelp.dsh.R
import dev.haelp.dsh.data.Mode
import dev.haelp.dsh.data.OutboxItem
import dev.haelp.dsh.work.OutboxWorker
import dev.haelp.dsh.work.SubscribeWorker
import java.io.IOException
import kotlinx.coroutines.launch

@Composable
fun PairScreen(busy: Boolean, problem: String?, pair: () -> Unit) {
    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.padding(32.dp), Arrangement.spacedBy(24.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
            Glyph(R.drawable.ic_dsh, null, Modifier.size(72.dp), MaterialTheme.colorScheme.primary)
            if (problem != null) Text(problem, color = MaterialTheme.colorScheme.error)
            Button(pair, enabled = !busy) { Text("Pair with DSH") }
        }
    }
}

@Composable
private fun Heading(text: String) = Text(
    text,
    Modifier.padding(start = 16.dp, end = 16.dp, top = 24.dp, bottom = 4.dp).semantics { heading() },
    style = MaterialTheme.typography.titleSmall,
    color = MaterialTheme.colorScheme.primary,
)

@Composable
private fun QueuedRow(item: OutboxItem, retry: () -> Unit, discard: () -> Unit) {
    ListItem(
        { Text(item.text.ifBlank { item.files.joinToString { it.name } }, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        supportingContent = {
            if (item.error == null) Text("Waiting to send") else Text(item.error, color = MaterialTheme.colorScheme.error)
        },
        trailingContent = {
            Row {
                GlyphButton(R.drawable.ic_retry, "Send now", onClick = retry)
                GlyphButton(R.drawable.ic_close, "Discard", onClick = discard)
            }
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(app: DshApp, close: () -> Unit, unpair: suspend () -> Unit, systemSettings: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val summary by app.store.summary.collectAsStateWithLifecycle()
    val pushProblem by app.push.error.collectAsStateWithLifecycle()
    val queued by app.outbox.items.collectAsStateWithLifecycle()
    var confirmApprovals by remember { mutableStateOf(app.store.confirmApprovals) }
    var live by remember { mutableStateOf(app.store.liveStatus) }
    var confirming by remember { mutableStateOf(false) }
    fun act(task: suspend () -> Unit) = scope.launch {
        try {
            task()
        } catch (error: IOException) {
            snackbar.showSnackbar(describe(error))
        }
    }
    LaunchedEffect(Unit) { app.sync.refreshQuietly() }

    Scaffold(
        topBar = { TopAppBar({ Text("Settings") }, navigationIcon = { GlyphButton(R.drawable.ic_close, "Close", onClick = close) }) },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(Modifier.padding(padding).verticalScroll(rememberScrollState())) {
            if (queued.isNotEmpty()) {
                Heading("Unsent prompts")
                for (item in queued) {
                    QueuedRow(item, retry = {
                        scope.launch {
                            app.outbox.setError(item.id, null)
                            OutboxWorker.enqueue(app)
                        }
                    }, discard = { scope.launch { app.outbox.remove(item.id) } })
                }
            }
            Heading("Send notifications")
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(16.dp, 8.dp)) {
                Mode.entries.forEachIndexed { index, mode ->
                    SegmentedButton(
                        summary?.mode == mode,
                        { act { app.sync.setMode(mode) } },
                        SegmentedButtonDefaults.itemShape(index, Mode.entries.size),
                    ) { Text(mode.label) }
                }
            }
            Text(
                "Auto sends only while the Mac is locked or its lid is closed.",
                Modifier.padding(horizontal = 16.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            pushProblem?.let { Text(it, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error) }
            Heading("This phone")
            Toggle("Confirm approvals with screen lock", confirmApprovals) {
                confirmApprovals = it
                app.store.confirmApprovals = it
            }
            Toggle("Live status", live) {
                live = it
                app.store.liveStatus = it
                SubscribeWorker.enqueue(app)
            }
            Link("Sounds and Do Not Disturb", systemSettings)
            Link("Use DSH as the assistant") { context.startActivity(assistantSettings(context.packageManager)) }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            ListItem(
                { Text("Unpair this phone", color = MaterialTheme.colorScheme.error) },
                Modifier.clickable { confirming = true },
            )
        }
    }
    if (confirming) {
        AlertDialog(
            { confirming = false },
            { TextButton({ confirming = false; act(unpair) }) { Text("Unpair") } },
            dismissButton = { TextButton({ confirming = false }) { Text("Cancel") } },
            title = { Text("Unpair this phone?") },
            text = { Text("Unsent prompts are deleted from it.") },
        )
    }
}

/** The assistant role cannot be requested, only chosen in the system settings. */
private fun assistantSettings(packages: android.content.pm.PackageManager): Intent =
    listOf(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS), Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
        .firstOrNull { it.resolveActivity(packages) != null } ?: Intent(Settings.ACTION_SETTINGS)

@Composable
private fun Toggle(label: String, value: Boolean, change: (Boolean) -> Unit) = ListItem(
    { Text(label) },
    Modifier.toggleable(value, role = Role.Switch, onValueChange = change),
    trailingContent = { Switch(value, null) },
)

@Composable
private fun Link(label: String, open: () -> Unit) = ListItem({ Text(label) }, Modifier.clickable(onClick = open))
