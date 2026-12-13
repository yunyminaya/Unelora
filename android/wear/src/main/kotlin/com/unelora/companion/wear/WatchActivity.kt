package com.unelora.companion.wear

import android.app.Activity
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.CompactChip
import androidx.wear.compose.material.ListHeader
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Scaffold
import androidx.wear.compose.material.Text
import androidx.wear.compose.material.TimeText
import androidx.wear.input.RemoteInputIntentHelper
import com.unelora.companion.core.OptionCard
import com.unelora.companion.core.Palette
import com.unelora.companion.core.WatchCommand
import com.unelora.companion.core.WatchSnapshot
import kotlinx.coroutines.launch
import java.util.UUID

class WatchActivity : ComponentActivity() {
    private lateinit var link: WatchLink

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        link = WatchLink(this)
        setContent { MaterialTheme { WatchHome(link) } }
    }

    override fun onStart() {
        super.onStart()
        link.start()
    }

    override fun onStop() {
        link.stop()
        super.onStop()
    }
}

private const val TEXT_KEY = "text"

/** Who a dictated message goes to: one agent, or everyone when the id is null. */
private data class Recipient(val agentId: String?)

@Composable
private fun WatchHome(link: WatchLink) {
    val snapshot by link.snapshot.collectAsStateWithLifecycle()
    val note by link.note.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val list = rememberScalingLazyListState()
    var recipient by remember { mutableStateOf<Recipient?>(null) }

    LaunchedEffect(Unit) { link.load() }

    val dictate = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val to = recipient
        recipient = null
        if (result.resultCode != Activity.RESULT_OK || to == null) return@rememberLauncherForActivityResult
        val text = result.data?.let { RemoteInput.getResultsFromIntent(it)?.getCharSequence(TEXT_KEY)?.toString() }?.trim()
        if (text.isNullOrEmpty()) return@rememberLauncherForActivityResult
        val command = if (to.agentId == null) {
            WatchCommand(UUID.randomUUID().toString(), WatchCommand.SEND_ALL, text = text)
        } else {
            WatchCommand(UUID.randomUUID().toString(), WatchCommand.SEND, text = text, agentId = to.agentId, speak = true)
        }
        scope.launch { link.send(command) }
    }

    fun ask(to: Recipient, label: String) {
        recipient = to
        val intent: Intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
        RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(RemoteInput.Builder(TEXT_KEY).setLabel(label).build()))
        dictate.launch(intent)
    }

    Scaffold(timeText = { TimeText() }) {
        ScalingLazyColumn(state = list, modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            note?.let { text ->
                item {
                    CompactChip(
                        onClick = { link.clearNote() },
                        label = { Text(text, maxLines = 2, textAlign = TextAlign.Center) },
                        colors = ChipDefaults.secondaryChipColors(),
                    )
                }
            }
            val current = snapshot
            when {
                current == null -> item { Quiet("Abre Unelora en el teléfono.") }
                !current.paired -> item { Quiet("Empareja Unelora en el teléfono primero.") }
                else -> {
                    if (current.asks.isNotEmpty()) {
                        item { ListHeader { Text("Esperan tu respuesta") } }
                        current.asks.forEach { askItem ->
                            item(key = "q-" + askItem.id) { AskHeader(askItem) }
                            items(askItem.options, key = { "o-" + askItem.id + it }) { option ->
                                Chip(
                                    onClick = {
                                        scope.launch {
                                            link.send(
                                                WatchCommand(
                                                    UUID.randomUUID().toString(), WatchCommand.ANSWER,
                                                    requestId = askItem.id, threadId = askItem.threadId, choice = option,
                                                ),
                                            )
                                        }
                                    },
                                    label = { Text(option, maxLines = 2) },
                                    colors = if (OptionCard.isRefusal(option)) ChipDefaults.secondaryChipColors() else ChipDefaults.primaryChipColors(),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }
                    }
                    if (current.agents.isNotEmpty()) {
                        item { ListHeader { Text("Agentes") } }
                        item {
                            Chip(
                                onClick = { ask(Recipient(null), "Decir a todos") },
                                label = { Text("Decir a todos") },
                                colors = ChipDefaults.secondaryChipColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        items(current.agents, key = { "a-" + it.id }) { agent ->
                            Chip(
                                onClick = { ask(Recipient(agent.id), "Mensaje para ${agent.name}") },
                                label = { Text(agent.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                secondaryLabel = if (agent.working) ({ Text("Trabajando…") }) else null,
                                icon = { Dot(agent.color) },
                                colors = ChipDefaults.secondaryChipColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    } else {
                        item { Quiet("Aún no hay agentes.") }
                    }
                }
            }
        }
    }
}

@Composable
private fun AskHeader(ask: WatchSnapshot.Ask) {
    Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
        Text(
            "${ask.agent}: ${ask.question}",
            maxLines = 5,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.body2,
        )
    }
}

@Composable
private fun Quiet(text: String) {
    Text(text, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(16.dp), color = MaterialTheme.colors.onSurfaceVariant)
}

@Composable
private fun Dot(color: String) {
    Box(Modifier.size(14.dp).clip(CircleShape).background(Color(Palette.argb(color))))
}
