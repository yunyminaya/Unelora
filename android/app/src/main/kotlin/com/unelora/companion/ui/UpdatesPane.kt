package com.unelora.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.unelora.companion.Session
import com.unelora.companion.SessionUi
import com.unelora.companion.core.ChatRef
import com.unelora.companion.core.OptionCard
import com.unelora.companion.core.PendingAsk
import com.unelora.companion.core.updates

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UpdatesPane(session: Session, ui: SessionUi, onOpen: (String) -> Unit, onBack: (() -> Unit)?) {
    val updates = remember(ui.state) { ui.state.updates() }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text("Novedades") },
            navigationIcon = {
                if (onBack != null) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver") }
                }
            },
        )
        if (!ui.state.hydrated) {
            Quiet("Cargando lo que pasa en tu computadora…")
            return@Column
        }
        if (updates.isEmpty) {
            Quiet("Todo tranquilo. Nada espera tu respuesta.")
            return@Column
        }
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (updates.needsYou.isNotEmpty()) {
                item { Heading("Esperan tu respuesta") }
                items(updates.needsYou, key = { "ask-" + it.chat.threadId }) { ask ->
                    AskCard(ask, onOpen = { onOpen(ask.chat.threadId) }) { choice -> session.answer(ask.chat.threadId, ask.card, choice) }
                }
            }
            if (updates.working.isNotEmpty()) {
                item { Heading("Trabajando") }
                items(updates.working, key = { "work-" + it.threadId }) { chat -> ChatLine(chat, "Trabajando…") { onOpen(chat.threadId) } }
            }
            if (updates.toReview.isNotEmpty()) {
                item { Heading("Para revisar") }
                items(updates.toReview, key = { "review-" + it.threadId }) { chat ->
                    val last = ui.state.messages(chat.threadId).lastOrNull { it.isConversation }?.text.orEmpty()
                    ChatLine(chat, last.lineSequence().firstOrNull { it.isNotBlank() }.orEmpty()) { onOpen(chat.threadId) }
                }
            }
        }
    }
}

@Composable
private fun Quiet(text: String) {
    Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
        Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun Heading(text: String) {
    Text(text, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 12.dp, bottom = 4.dp))
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AskCard(ask: PendingAsk, onOpen: () -> Unit, onChoose: (String) -> Unit) {
    Surface(shape = RoundedCornerShape(16.dp), tonalElevation = 2.dp, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Dot(ask.chat.color)
                Spacer(Modifier.width(8.dp))
                Text(chatTitle(ask.chat), style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text(ask.question, style = MaterialTheme.typography.bodyMedium)
            val options = ask.card.tapOptions
            if (options.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    options.forEach { option ->
                        if (OptionCard.isRefusal(option)) OutlinedButton(onClick = { onChoose(option) }) { Text(option) }
                        else FilledTonalButton(onClick = { onChoose(option) }) { Text(option) }
                    }
                }
            } else {
                Text("Responde esto en la computadora.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton(onClick = onOpen) { Text("Abrir la conversación") }
        }
    }
}

@Composable
private fun ChatLine(chat: ChatRef, detail: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Dot(chat.color)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(chatTitle(chat), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (detail.isNotBlank()) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun Dot(color: String) {
    Box(Modifier.size(12.dp).clip(CircleShape).background(botColor(color)))
}
