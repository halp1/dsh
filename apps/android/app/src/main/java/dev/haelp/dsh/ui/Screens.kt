package dev.haelp.dsh.ui

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.haelp.dsh.DshApp
import dev.haelp.dsh.R
import dev.haelp.dsh.data.Kind
import dev.haelp.dsh.data.Mode
import dev.haelp.dsh.data.OutboxItem
import dev.haelp.dsh.data.RunningSession
import dev.haelp.dsh.data.Transcript
import dev.haelp.dsh.data.TranscriptMessage
import dev.haelp.dsh.work.OutboxWorker
import dev.haelp.dsh.work.SubscribeWorker
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val REFRESH_MS = 5_000L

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

/** Refresh while the screen is in front. */
@Composable
private fun KeepFresh(app: DshApp) {
    val lifecycle = LocalLifecycleOwner.current
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                app.sync.refreshQuietly()
                delay(REFRESH_MS)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionsScreen(app: DshApp, open: (Screen) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val summary by app.store.summary.collectAsStateWithLifecycle()
    val reachable by app.store.reachable.collectAsStateWithLifecycle()
    val queued by app.outbox.items.collectAsStateWithLifecycle()
    var refreshing by remember { mutableStateOf(false) }

    KeepFresh(app)
    fun act(task: suspend () -> Unit) = scope.launch {
        try {
            task()
        } catch (error: IOException) {
            snackbar.showSnackbar(describe(error))
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("DSH") },
                actions = {
                    GlyphButton(R.drawable.ic_open, "Open DSH", enabled = reachable) { context.startActivity(LaunchActivity.web(context)) }
                    GlyphButton(R.drawable.ic_settings, "Settings") { open(Screen.Settings) }
                },
            )
        },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                { Text("New prompt") },
                { Glyph(R.drawable.ic_add, null) },
                { context.startActivity(Intent(context, PromptActivity::class.java)) },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        PullToRefreshBox(refreshing, {
            refreshing = true
            act { app.sync.refresh() }.invokeOnCompletion { refreshing = false }
        }, Modifier.padding(padding).fillMaxSize()) {
            val state = summary
            val list = rememberLazyListState()
            // The list holds its place by item, which would leave a new request hidden above the top.
            SideEffect { if (!list.canScrollBackward) list.requestScrollToItem(0) }
            LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(bottom = 96.dp)) {
                if (!reachable) item("offline") {
                    Surface(Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.secondaryContainer) {
                        Text(state?.let { "Not reachable. Updated ${ago(it.at)}" } ?: "Not reachable", Modifier.padding(16.dp, 12.dp))
                    }
                }
                if (queued.isNotEmpty()) {
                    item("queued") { Heading("Outbox") }
                    items(queued, { "queued-${it.id}" }) { item ->
                        QueuedRow(item, retry = {
                            scope.launch {
                                app.outbox.setError(item.id, null)
                                OutboxWorker.enqueue(app)
                            }
                        }, discard = { scope.launch { app.outbox.remove(item.id) } })
                    }
                }
                val pending = state?.pending.orEmpty()
                if (pending.isNotEmpty()) {
                    item("pending") { Heading("Waiting on you") }
                    items(pending, { "pending-${it.id}" }) { request ->
                        ListItem(
                            { Text(request.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            Modifier.clickable { context.startActivity(DecisionActivity.intent(context, request.id)) },
                            supportingContent = {
                                val text = when (request.kind) {
                                    Kind.Plan -> "Plan ready for review"
                                    Kind.Question -> request.questions.firstOrNull()?.question ?: "Question"
                                    else -> "Allow ${request.tool ?: "this"}?"
                                }
                                Text(text, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            },
                            leadingContent = { Glyph(R.drawable.ic_bell, null, tint = MaterialTheme.colorScheme.primary) },
                        )
                    }
                }
                val running = state?.running.orEmpty()
                if (running.isNotEmpty()) {
                    item("running") { Heading("Running") }
                    items(running, { "running-${it.sessionId}" }) { session ->
                        RunningRow(
                            session,
                            canPause = state?.canPause == true,
                            open = { open(Screen.Reader(session.sessionId)) },
                            pause = { act { app.sync.pause(!session.paused, session.sessionId) } },
                            stop = { act { app.sync.stop(session.sessionId) } },
                        )
                    }
                }
                if (state != null && queued.isEmpty() && pending.isEmpty() && running.isEmpty() && state.recent.isEmpty()) {
                    item("empty") { Text("No sessions yet", Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
                val live = running.mapTo(HashSet()) { it.sessionId }
                val recent = state?.recent.orEmpty().filter { it.sessionId !in live }
                if (recent.isNotEmpty()) {
                    item("recent") { Heading("Recent") }
                    items(recent, { "recent-${it.sessionId}" }) { session ->
                        val workspace = state?.workspaces?.find { it.id == session.workspaceId }?.title
                        ListItem(
                            { Text(session.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            Modifier.clickable { open(Screen.Reader(session.sessionId)) },
                            supportingContent = workspace?.let { { Text(it, maxLines = 1) } },
                            trailingContent = { Text(ago(session.updatedAt)) },
                        )
                    }
                }
            }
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
private fun RunningRow(session: RunningSession, canPause: Boolean, open: () -> Unit, pause: () -> Unit, stop: () -> Unit) {
    ListItem(
        { Text(session.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        Modifier.clickable(onClick = open),
        supportingContent = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(if (session.paused) "Paused" else session.activity ?: "Working", maxLines = 1, overflow = TextOverflow.Ellipsis)
                session.todos?.let { todos -> LinearProgressIndicator({ todos.done.toFloat() / todos.total }, Modifier.fillMaxWidth()) }
            }
        },
        trailingContent = {
            Row {
                if (canPause) {
                    GlyphButton(
                        if (session.paused) R.drawable.ic_play else R.drawable.ic_pause,
                        "${if (session.paused) "Resume" else "Pause"} ${session.label}",
                        onClick = pause,
                    )
                }
                GlyphButton(R.drawable.ic_stop, "Stop ${session.label}", onClick = stop)
            }
        },
    )
}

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
fun ReaderScreen(app: DshApp, sessionId: String, back: () -> Unit) {
    val context = LocalContext.current
    val summary by app.store.summary.collectAsStateWithLifecycle()
    val reachable by app.store.reachable.collectAsStateWithLifecycle()
    val session = summary?.recent?.find { it.sessionId == sessionId }
    val title = session?.title ?: summary?.running?.find { it.sessionId == sessionId }?.label ?: "Session"
    var transcript by remember(sessionId) { mutableStateOf<Transcript?>(null) }
    var problem by remember(sessionId) { mutableStateOf<String?>(null) }

    KeepFresh(app)
    LaunchedEffect(sessionId, session?.revision) {
        transcript = transcript ?: app.store.transcript(sessionId)
        try {
            transcript = app.sync.transcript(sessionId, session?.revision)
            problem = null
        } catch (error: IOException) {
            problem = describe(error)
        }
    }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { GlyphButton(R.drawable.ic_back, "Back", onClick = back) },
                actions = {
                    GlyphButton(R.drawable.ic_open, "Open in DSH", enabled = reachable) { context.startActivity(LaunchActivity.session(context, sessionId)) }
                },
            )
        },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                { Text("Reply") },
                { Glyph(R.drawable.ic_send, null) },
                { context.startActivity(PromptActivity.reply(context, sessionId, title)) },
            )
        },
    ) { padding ->
        val messages = transcript?.messages
        if (messages == null) {
            Column(Modifier.padding(padding).fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
                if (problem == null) CircularProgressIndicator() else Text(problem.orEmpty())
            }
            return@Scaffold
        }
        val list = rememberLazyListState(initialFirstVisibleItemIndex = (messages.size - 1).coerceAtLeast(0))
        SelectionContainer(Modifier.padding(padding)) {
            LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(16.dp, 16.dp, 16.dp, 96.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                items(messages, { it.seq }) { Message(it) }
            }
        }
    }
}

@Composable
private fun Message(message: TranscriptMessage) {
    val text = if (message.truncated) "${message.text}…" else message.text
    if (message.role != "user") return Text(text, style = MaterialTheme.typography.bodyLarge)
    Row(Modifier.fillMaxWidth(), Arrangement.End) {
        Surface(Modifier.widthIn(max = 320.dp), MaterialTheme.shapes.large, MaterialTheme.colorScheme.secondaryContainer) {
            Text(text, Modifier.padding(16.dp, 12.dp), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(app: DshApp, back: () -> Unit, unpair: suspend () -> Unit, systemSettings: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val summary by app.store.summary.collectAsStateWithLifecycle()
    val pushProblem by app.push.error.collectAsStateWithLifecycle()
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

    Scaffold(
        topBar = { TopAppBar({ Text("Settings") }, navigationIcon = { GlyphButton(R.drawable.ic_back, "Back", onClick = back) }) },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(Modifier.padding(padding).verticalScroll(rememberScrollState())) {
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
            text = { Text("Unsent prompts and saved transcripts are deleted from it.") },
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
