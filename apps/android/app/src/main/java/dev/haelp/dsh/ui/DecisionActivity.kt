package dev.haelp.dsh.ui

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import dev.haelp.dsh.R
import dev.haelp.dsh.data.Answer
import dev.haelp.dsh.data.AnswerItem
import dev.haelp.dsh.data.Interaction
import dev.haelp.dsh.data.Kind
import dev.haelp.dsh.data.Question
import dev.haelp.dsh.dsh
import dev.haelp.dsh.notify.unique
import java.io.IOException
import kotlinx.coroutines.launch

/** Shows one waiting request in full and answers it. */
class DecisionActivity : FragmentActivity() {
    private var request by mutableStateOf<Interaction?>(null)
    private var loading by mutableStateOf(true)
    private var busy by mutableStateOf(false)
    private var problem by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            DshTheme { DecisionScreen(request, loading, busy, problem, ::finish, ::load, ::decide, ::send) }
        }
        load(approve = savedInstanceState == null && intent.getBooleanExtra(APPROVE, false))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        request = null
        load(approve = intent.getBooleanExtra(APPROVE, false))
    }

    private fun load(approve: Boolean = false) {
        val id = intent.getStringExtra(ID) ?: return finish()
        problem = null
        loading = true
        lifecycleScope.launch {
            try {
                // A notification holds a shortened copy, so the whole request always comes from the host.
                request = dsh.sync.refresh().pending.find { it.id == id }
                if (request == null) dsh.notifier.cancelRequest(id)
            } catch (error: IOException) {
                request = dsh.store.summary.value?.pending?.find { it.id == id }
                problem = describe(error)
            }
            loading = false
            if (approve && problem == null && request?.complete == true) decide("approve", null)
        }
    }

    private fun decide(decision: String, text: String?) {
        val id = request?.id ?: return
        if (decision == "approve" && dsh.store.confirmApprovals) confirm { send(Answer(id, decision, text)) }
        else send(Answer(id, decision, text))
    }

    private fun send(answer: Answer) {
        if (busy) return
        busy = true
        problem = null
        lifecycleScope.launch {
            try {
                if (dsh.sync.answer(answer)) finish() else request = null
            } catch (error: IOException) {
                problem = describe(error)
            }
            busy = false
        }
    }

    /** A phone without a screen lock has nothing to confirm with, so approving there takes this screen alone. */
    private fun confirm(then: () -> Unit) {
        val allowed = BIOMETRIC_STRONG or DEVICE_CREDENTIAL
        if (BiometricManager.from(this).canAuthenticate(allowed) != BiometricManager.BIOMETRIC_SUCCESS) return then()
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = then()
        }
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Approve ${request?.tool ?: "this"}")
            .setSubtitle(request?.label)
            .setAllowedAuthenticators(allowed)
            .build()
        BiometricPrompt(this, ContextCompat.getMainExecutor(this), callback).authenticate(info)
    }

    companion object {
        private const val ID = "id"
        private const val APPROVE = "approve"

        /** @param approve go straight to the fingerprint once the whole request is on screen. */
        fun intent(context: Context, id: String, approve: Boolean = false): Intent = Intent(context, DecisionActivity::class.java)
            .unique(id, if (approve) "approve" else "open")
            .putExtra(ID, id)
            .putExtra(APPROVE, approve)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DecisionScreen(
    request: Interaction?,
    loading: Boolean,
    busy: Boolean,
    problem: String?,
    close: () -> Unit,
    retry: () -> Unit,
    decide: (String, String?) -> Unit,
    send: (Answer) -> Unit,
) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(request?.label ?: "Request", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { GlyphButton(R.drawable.ic_close, "Close", onClick = close) },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).imePadding().fillMaxSize()) {
            when {
                loading -> Centered { CircularProgressIndicator() }
                request == null && problem != null -> Centered {
                    Text(problem)
                    Button(onClick = retry) { Text("Try again") }
                }
                request == null -> Centered { Text("This request is no longer waiting") }
                request.kind == Kind.Question -> QuestionForm(request, busy, problem, send)
                else -> ApprovalForm(request, busy, problem, retry, decide)
            }
        }
    }
}

@Composable
private fun Centered(content: @Composable () -> Unit) =
    Column(Modifier.fillMaxSize().padding(24.dp), Arrangement.spacedBy(16.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) { content() }

@Composable
private fun ApprovalForm(request: Interaction, busy: Boolean, problem: String?, retry: () -> Unit, decide: (String, String?) -> Unit) {
    var feedback by remember(request.id) { mutableStateOf("") }
    val plan = request.kind == Kind.Plan
    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            Arrangement.spacedBy(16.dp),
        ) {
            Text(if (plan) "Approve this plan?" else "Allow ${request.tool ?: "this"}?", style = MaterialTheme.typography.headlineSmall)
            request.reason?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
            request.detail?.let { if (plan) SelectionContainer { Text(it) } else Code(it) }
            if (request.detail == null) Text("DSH did not say what this call does.", color = MaterialTheme.colorScheme.error)
            if (request.detailTruncated) Text("Too long to show here. Open DSH to read all of it.", color = MaterialTheme.colorScheme.error)
            if (plan) {
                OutlinedTextField(feedback, { feedback = it }, Modifier.fillMaxWidth(), label = { Text("Changes") }, minLines = 2)
            }
        }
        Footer(problem, retry) {
            OutlinedButton({ decide("deny", feedback.trim().ifEmpty { null }) }, Modifier.weight(1f), enabled = !busy) {
                Text(if (!plan) "Deny" else if (feedback.isBlank()) "Keep planning" else "Send changes")
            }
            Button({ decide("approve", null) }, Modifier.weight(1f), enabled = !busy && feedback.isBlank() && !request.detailTruncated) {
                Text("Approve")
            }
        }
    }
}

@Composable
private fun Code(text: String) = SelectionContainer {
    Text(
        text,
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerHigh, MaterialTheme.shapes.medium)
            .horizontalScroll(rememberScrollState())
            .padding(16.dp),
        fontFamily = FontFamily.Monospace,
        style = MaterialTheme.typography.bodyMedium,
        softWrap = false,
    )
}

@Composable
private fun QuestionForm(request: Interaction, busy: Boolean, problem: String?, send: (Answer) -> Unit) {
    val selected = remember(request.id) { mutableStateMapOf<String, Set<String>>() }
    val typed = remember(request.id) { mutableStateMapOf<String, String>() }
    val answers = request.questions.map { question ->
        AnswerItem(question.id, selected[question.id].orEmpty().toList(), typed[question.id]?.trim()?.ifEmpty { null })
    }
    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            Arrangement.spacedBy(24.dp),
        ) {
            for (question in request.questions) {
                QuestionBlock(question, selected[question.id].orEmpty(), typed[question.id].orEmpty(), { labels ->
                    selected[question.id] = labels
                    if (!question.multiSelect) typed.remove(question.id)
                }, { text ->
                    typed[question.id] = text
                    if (!question.multiSelect && text.isNotBlank()) selected.remove(question.id)
                })
            }
        }
        Footer(problem, null) {
            val complete = answers.all { it.selected.isNotEmpty() || it.custom != null }
            Button({ send(Answer(request.id, answers = answers)) }, Modifier.weight(1f), enabled = !busy && complete) { Text("Answer") }
        }
    }
}

@Composable
private fun QuestionBlock(question: Question, selected: Set<String>, typed: String, select: (Set<String>) -> Unit, type: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(question.question, style = MaterialTheme.typography.titleLarge)
        Column(Modifier.selectableGroup()) {
            for (option in question.options) {
                val on = option.label in selected
                val toggle = if (question.multiSelect) {
                    Modifier.toggleable(on, role = Role.Checkbox) { select(if (it) selected + option.label else selected - option.label) }
                } else {
                    Modifier.selectable(on, role = Role.RadioButton) { select(setOf(option.label)) }
                }
                Row(Modifier.fillMaxWidth().then(toggle).padding(vertical = 12.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
                    if (question.multiSelect) Checkbox(on, null) else RadioButton(on, null)
                    Column {
                        Text(option.label, style = MaterialTheme.typography.bodyLarge)
                        option.description?.let {
                            Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
        OutlinedTextField(typed, type, Modifier.fillMaxWidth(), label = { Text(if (question.options.isEmpty()) "Answer" else "Other") })
    }
}

@Composable
private fun Footer(problem: String?, retry: (() -> Unit)?, buttons: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp), Arrangement.spacedBy(12.dp)) {
        if (problem != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(problem, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                if (retry != null) GlyphButton(R.drawable.ic_retry, "Try again", onClick = retry)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), content = buttons)
    }
}
