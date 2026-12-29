package dev.haelp.dsh.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.speech.RecognizerIntent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import dev.haelp.dsh.R
import dev.haelp.dsh.data.OutboxFile
import dev.haelp.dsh.data.Summary
import dev.haelp.dsh.dsh
import dev.haelp.dsh.work.OutboxWorker
import java.io.IOException
import java.util.TimeZone
import kotlinx.coroutines.launch

/** Where a prompt goes: an existing session, or a new one in a workspace. */
data class Target(val title: String, val sessionId: String? = null, val workspaceId: String? = null)

/** A sheet over whatever is open, from the assistant gesture, a share, the widget, or a shortcut. */
class PromptActivity : ComponentActivity() {
    private var text by mutableStateOf("")
    private var files by mutableStateOf(listOf<Uri>())
    private var target by mutableStateOf<Target?>(null)
    private var sending by mutableStateOf(false)
    private var problem by mutableStateOf<String?>(null)

    private val dictation = registerForActivityResult(StartActivityForResult()) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@registerForActivityResult
        val heard = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull() ?: return@registerForActivityResult
        text = if (text.isBlank()) heard else "${text.trimEnd()} $heard"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (dsh.vault.token.value == null) {
            startActivity(Intent(this, HomeActivity::class.java))
            return finish()
        }
        if (savedInstanceState == null) {
            read(intent)
        } else {
            text = savedInstanceState.getString("text").orEmpty()
            files = savedInstanceState.getStringArrayList("files").orEmpty().map(Uri::parse)
            target = savedInstanceState.getString("title")?.let {
                Target(it, savedInstanceState.getString("session"), savedInstanceState.getString("workspace"))
            }
        }
        lifecycleScope.launch { dsh.sync.refreshQuietly() }
        setContent {
            val summary by dsh.store.summary.collectAsStateWithLifecycle()
            DshTheme {
                PromptSheet(
                    text = text,
                    onText = { text = it },
                    files = files.map(::describe),
                    onRemove = { index -> files = files.filterIndexed { i, _ -> i != index } },
                    summary = summary,
                    target = target ?: defaultTarget(summary),
                    onTarget = { target = it },
                    sending = sending,
                    problem = problem,
                    onDictate = ::dictate,
                    onSend = { send(target ?: defaultTarget(summary)) },
                    onDismiss = ::finish,
                )
            }
        }
        if (savedInstanceState == null && intent.action == Intent.ACTION_ASSIST) dictate()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        read(intent)
        if (intent.action == Intent.ACTION_ASSIST) dictate()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("text", text)
        outState.putStringArrayList("files", ArrayList(files.map(Uri::toString)))
        target?.let {
            outState.putString("title", it.title)
            outState.putString("session", it.sessionId)
            outState.putString("workspace", it.workspaceId)
        }
    }

    private fun read(intent: Intent) {
        intent.getStringExtra(SESSION)?.let { target = Target(intent.getStringExtra(TITLE) ?: "Session", sessionId = it) }
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
        val shared = listOfNotNull(intent.getStringExtra(Intent.EXTRA_SUBJECT), intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
        text = (listOf(text) + shared).filter(String::isNotBlank).distinct().joinToString("\n")
        val streams = if (intent.action == Intent.ACTION_SEND) {
            listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        } else {
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        }
        // This activity is exported. Only other apps' content may be attached, never this app's own files.
        files = (files + streams.filter { it.scheme == "content" && it.authority?.startsWith(packageName) != true }).distinct().take(10)
    }

    private fun dictate() {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        if (intent.resolveActivity(packageManager) == null) problem = "This phone has no speech recognition" else dictation.launch(intent)
    }

    private fun defaultTarget(summary: Summary?): Target? {
        val workspaces = summary?.workspaces.orEmpty()
        val latest = summary?.recent?.firstNotNullOfOrNull { it.workspaceId }
        val workspace = workspaces.find { it.id == dsh.store.lastWorkspace } ?: workspaces.find { it.id == latest } ?: workspaces.firstOrNull()
        return workspace?.let { Target(it.title, workspaceId = it.id) }
    }

    private fun describe(uri: Uri): OutboxFile {
        val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
        return OutboxFile(name ?: "attachment", contentResolver.getType(uri) ?: "application/octet-stream")
    }

    private fun send(target: Target?) {
        if (sending) return
        sending = true
        problem = null
        // The app's scope, so closing the sheet does not lose a prompt that is being written to disk.
        val job = dsh.scope.launch {
            try {
                dsh.outbox.add(
                    text = text.trim(),
                    sessionId = target?.sessionId,
                    workspaceId = target?.workspaceId,
                    timeZone = TimeZone.getDefault().id,
                    createdAt = System.currentTimeMillis(),
                    attachments = files.map { uri ->
                        describe(uri) to { contentResolver.openInputStream(uri) ?: throw IOException("An attachment is no longer available") }
                    },
                )
                target?.workspaceId?.let { dsh.store.lastWorkspace = it }
                OutboxWorker.enqueue(dsh)
            } catch (error: Exception) {
                problem = error.message ?: "The prompt could not be saved"
            }
        }
        lifecycleScope.launch {
            job.join()
            sending = false
            if (problem != null) return@launch
            val message = if (dsh.store.reachable.value) "Sending to ${target?.title ?: "DSH"}" else "Will send when DSH is reachable"
            Toast.makeText(this@PromptActivity, message, Toast.LENGTH_SHORT).show()
            finish()
        }
    }

    companion object {
        private const val SESSION = "session"
        private const val TITLE = "title"

        fun reply(context: Context, sessionId: String, title: String): Intent =
            Intent(context, PromptActivity::class.java).putExtra(SESSION, sessionId).putExtra(TITLE, title)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PromptSheet(
    text: String,
    onText: (String) -> Unit,
    files: List<OutboxFile>,
    onRemove: (Int) -> Unit,
    summary: Summary?,
    target: Target?,
    onTarget: (Target) -> Unit,
    sending: Boolean,
    problem: String?,
    onDictate: () -> Unit,
    onSend: () -> Unit,
    onDismiss: () -> Unit,
) {
    val focus = remember { FocusRequester() }
    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().imePadding().padding(horizontal = 16.dp).padding(bottom = 16.dp), Arrangement.spacedBy(12.dp)) {
            TargetPicker(summary, target, onTarget)
            OutlinedTextField(
                text, onText, Modifier.fillMaxWidth().focusRequester(focus),
                label = { Text("Prompt") }, minLines = 3, maxLines = 10,
            )
            if (files.isNotEmpty()) {
                Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                    files.forEachIndexed { index, file ->
                        InputChip(true, { onRemove(index) }, { Text(file.name, maxLines = 1) }, trailingIcon = { Glyph(R.drawable.ic_close, "Remove ${file.name}") })
                    }
                }
            }
            if (problem != null) Text(problem, color = MaterialTheme.colorScheme.error)
            Row(verticalAlignment = Alignment.CenterVertically) {
                GlyphButton(R.drawable.ic_mic, "Dictate", onClick = onDictate)
                Spacer(Modifier.weight(1f))
                Button(onSend, enabled = !sending && (text.isNotBlank() || files.isNotEmpty())) { Text("Send") }
            }
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
}

@Composable
private fun TargetPicker(summary: Summary?, target: Target?, onTarget: (Target) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Row {
        AssistChip(
            { open = true },
            { Text(target?.let { if (it.sessionId == null) "New chat in ${it.title}" else it.title } ?: "New chat", maxLines = 1, overflow = TextOverflow.Ellipsis) },
            leadingIcon = { Glyph(if (target?.sessionId == null) R.drawable.ic_add else R.drawable.ic_list, null) },
        )
        DropdownMenu(open, { open = false }) {
            fun choose(choice: Target) {
                open = false
                onTarget(choice)
            }
            for (workspace in summary?.workspaces.orEmpty()) {
                DropdownMenuItem(
                    { Text("New chat in ${workspace.title}") },
                    { choose(Target(workspace.title, workspaceId = workspace.id)) },
                    leadingIcon = { Glyph(R.drawable.ic_add, null) },
                )
            }
            val recent = summary?.recent.orEmpty().take(8)
            if (recent.isNotEmpty()) HorizontalDivider()
            for (session in recent) {
                DropdownMenuItem(
                    { Text(session.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    { choose(Target(session.title, sessionId = session.sessionId)) },
                    leadingIcon = { Glyph(R.drawable.ic_list, null) },
                )
            }
        }
    }
}
