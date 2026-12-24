package com.unelora.companion.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.unelora.companion.Session
import com.unelora.companion.SessionUi
import com.unelora.companion.core.ChatRef
import com.unelora.companion.core.chats
import com.unelora.companion.core.updates

/** What the right-hand pane, or the whole screen on a phone, is showing. */
private const val UPDATES = "updates"

/** A drop shorter than this says nothing, as on the Mac. */
private const val QUIET_DROP_MS = 4_000L

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(session: Session, ui: SessionUi) {
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    val snackbar = remember { SnackbarHostState() }

    LaunchedEffect(ui.problem) {
        ui.problem?.let { snackbar.showSnackbar(it); session.clearProblem() }
    }

    Scaffold(snackbarHost = { SnackbarHost(snackbar) }) { padding ->
        BoxWithConstraints(Modifier.fillMaxSize().padding(padding)) {
            val wide = maxWidth >= 600.dp
            val chats = ui.state.chats()
            val chat = chats.firstOrNull { it.threadId == selected }

            if (wide) {
                Row(Modifier.fillMaxSize()) {
                    Roster(session, ui, chats, selected, onSelect = { selected = it }, modifier = Modifier.width(340.dp).fillMaxHeight())
                    VerticalDivider()
                    Box(Modifier.weight(1f).fillMaxHeight()) {
                        when {
                            chat != null -> ChatPane(session, ui, chat, onBack = null)
                            else -> UpdatesPane(session, ui, onOpen = { selected = it }, onBack = null)
                        }
                    }
                }
            } else {
                BackHandler(enabled = selected != null) { selected = null }
                when {
                    selected == UPDATES -> UpdatesPane(session, ui, onOpen = { selected = it }, onBack = { selected = null })
                    chat != null -> ChatPane(session, ui, chat, onBack = { selected = null })
                    else -> Roster(session, ui, chats, selected, onSelect = { selected = it }, modifier = Modifier.fillMaxSize())
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Roster(
    session: Session,
    ui: SessionUi,
    chats: List<ChatRef>,
    selected: String?,
    onSelect: (String) -> Unit,
    modifier: Modifier,
) {
    val working = remember(ui.state) { ui.state.updates().working.mapTo(HashSet()) { it.threadId } }
    var late by remember { mutableStateOf(!ui.live) }
    LaunchedEffect(ui.live) {
        if (!ui.live) delay(QUIET_DROP_MS)
        late = !ui.live
    }
    var menu by remember { mutableStateOf(false) }
    var confirmForget by remember { mutableStateOf(false) }
    var explainVoice by remember { mutableStateOf(false) }
    if (explainVoice) PhoneControlDialog(onClose = { explainVoice = false })

    Column(modifier) {
        TopAppBar(
            title = {
                Column {
                    Text(ui.connection?.name ?: "Unelora", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        if (late) "Conectando…" else "Conectado",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            },
            actions = {
                TextButton(onClick = { menu = true }) { Text("Más") }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text("Manejar con la voz") }, onClick = { menu = false; explainVoice = true })
                    DropdownMenuItem(text = { Text("Olvidar esta computadora") }, onClick = { menu = false; confirmForget = true })
                }
            },
        )
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                RosterRow(
                    title = "Novedades",
                    subtitle = "Lo que espera tu respuesta, lo que está trabajando y lo que puedes revisar",
                    color = null,
                    bold = false,
                    selected = selected == UPDATES,
                    onClick = { onSelect(UPDATES) },
                )
                HorizontalDivider()
            }
            items(chats, key = { it.threadId }) { chat ->
                val last = ui.state.messages(chat.threadId).lastOrNull { it.isConversation }
                val unread = when (chat) {
                    is ChatRef.BotChat -> chat.threadId == chat.bot.threadId && chat.bot.unread
                    is ChatRef.RoomChat -> chat.room.unread
                }
                RosterRow(
                    title = chatTitle(chat),
                    subtitle = when {
                        chat.threadId in working -> "Trabajando…"
                        else -> last?.text?.lineSequence()?.firstOrNull { it.isNotBlank() } ?: last?.card?.title.orEmpty()
                    },
                    color = chat.color,
                    bold = unread,
                    selected = selected == chat.threadId,
                    onClick = { onSelect(chat.threadId) },
                )
            }
        }
    }

    if (confirmForget) {
        AlertDialog(
            onDismissRequest = { confirmForget = false },
            title = { Text("¿Olvidar esta computadora?") },
            text = { Text("El teléfono cierra su sesión y borra la clave. Para volver a conectarlo tendrás que emparejarlo otra vez.") },
            confirmButton = { TextButton(onClick = { confirmForget = false; session.forget() }) { Text("Olvidar") } },
            dismissButton = { TextButton(onClick = { confirmForget = false }) { Text("Cancelar") } },
        )
    }
}

@Composable
private fun RosterRow(title: String, subtitle: String, color: String?, bold: Boolean, selected: Boolean, onClick: () -> Unit) {
    Surface(color = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface) {
        Row(
            Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (color != null) {
                Box(Modifier.size(28.dp).clip(CircleShape).background(botColor(color)))
                Spacer(Modifier.width(12.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(
                    title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (subtitle.isNotBlank()) {
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

fun chatTitle(chat: ChatRef): String = when (chat) {
    is ChatRef.BotChat -> chat.threadTitle?.let { "${chat.bot.name} · $it" } ?: chat.bot.name
    is ChatRef.RoomChat -> chat.room.name
}
