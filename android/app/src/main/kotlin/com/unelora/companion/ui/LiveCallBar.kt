package com.unelora.companion.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.unelora.companion.core.ChatRef
import com.unelora.companion.core.LiveCallClock
import com.unelora.companion.core.LiveCallMachine.Phase
import com.unelora.companion.core.LiveCallState
import com.unelora.companion.live.LiveCallController
import com.unelora.companion.live.LiveCallUi
import com.unelora.companion.live.clientName
import com.unelora.companion.live.text

const val LIVE_DISCLOSURE =
    "Una llamada en vivo envía tu voz a OpenAI, junto con los mensajes recientes del chat, las respuestas del bot " +
        "y los detalles de cualquier aprobación que pida. La clave de OpenAI se queda en tu equipo."

/** The phone button in a bot chat's top bar: disclosure once, then the microphone, then the call. */
@Composable
fun LiveCallButton(controller: LiveCallController, call: LiveCallUi, chat: ChatRef.BotChat, remote: LiveCallState?) {
    val context = LocalContext.current
    var disclosing by remember { mutableStateOf(false) }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) controller.start(chat.bot.id, chat.bot.name, chat.threadId)
        else controller.micDenied(chat.bot.id, chat.bot.name, chat.threadId)
    }
    fun go() {
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (granted) controller.start(chat.bot.id, chat.bot.name, chat.threadId) else askMic.launch(Manifest.permission.RECORD_AUDIO)
    }
    // One call at a time, and not over another device's call on this chat.
    val enabled = remote == null && call.phase.let { controller.allowsStart(chat.threadId) }
    IconButton(
        onClick = { if (controller.disclosureDue) disclosing = true else go() },
        enabled = enabled,
    ) { Icon(Icons.Filled.Call, contentDescription = "Llamar a ${chat.bot.name}") }

    if (disclosing) {
        AlertDialog(
            onDismissRequest = { disclosing = false },
            title = { Text("Llamada en vivo") },
            text = { Text(LIVE_DISCLOSURE) },
            confirmButton = {
                Button(onClick = { disclosing = false; controller.acceptDisclosure(); go() }) { Text("Llamar") }
            },
            dismissButton = { TextButton(onClick = { disclosing = false }) { Text("Cancelar") } },
        )
    }
}

/** The bar above a chat while a call concerns it, or while another device holds a call on it. */
@Composable
fun LiveCallBar(controller: LiveCallController, call: LiveCallUi, threadId: String, remote: LiveCallState?) {
    val phase = call.phase
    val ours = phase !is Phase.Idle && controller.concerns(threadId)
    if (!ours && remote == null) return
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (!ours && remote != null) {
                Text("Llamada en curso desde ${clientName(remote.client)}.", style = MaterialTheme.typography.bodyMedium)
                return@Column
            }
            val status = when (phase) {
                is Phase.Starting -> "Llamando…"
                is Phase.Live -> if (call.connecting) "Conectando…" else "En llamada" + (call.elapsedSeconds?.let { " · ${LiveCallClock.text(it)}" } ?: "")
                is Phase.Ending -> "Colgando…"
                is Phase.Stopped -> phase.notice.text()
                Phase.Idle -> ""
            }
            Text(status, style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { contentDescription = status })
            if (phase is Phase.Live && call.captions.line.isNotBlank()) {
                Text(call.captions.line, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                when (phase) {
                    is Phase.Starting, is Phase.Live -> {
                        if (phase is Phase.Live) {
                            OutlinedButton(onClick = controller::toggleMute) { Text(if (call.muted) "Activar micrófono" else "Silenciar") }
                            OutlinedButton(onClick = controller::toggleSpeaker) { Text(if (call.speaker) "Altavoz: sí" else "Altavoz: no") }
                        }
                        Button(
                            onClick = controller::hangUp,
                            colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                        ) { Text("Colgar") }
                    }
                    is Phase.Stopped -> {
                        if (phase.notice.canRetry) FilledTonalButton(onClick = controller::retry) { Text("Reintentar") }
                        TextButton(onClick = controller::dismiss) { Text("Cerrar") }
                    }
                    else -> {}
                }
            }
        }
    }
}

/** Hold to talk: press and speak, let go to send; the bot's settled reply is read aloud. */
@Composable
fun WalkieButton(walkie: com.unelora.companion.live.WalkieController, chat: ChatRef) {
    val context = LocalContext.current
    val state by walkie.ui.collectAsState()
    val mine = state.threadId == chat.threadId
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val listening = mine && state.stage == com.unelora.companion.live.WalkieStage.Listening
    val label = when {
        !mine -> "Mantén para hablar"
        state.stage == com.unelora.companion.live.WalkieStage.Listening -> "Escuchando"
        state.stage == com.unelora.companion.live.WalkieStage.Waiting -> "Esperando la respuesta"
        state.stage == com.unelora.companion.live.WalkieStage.Speaking -> "Leyendo la respuesta"
        else -> "Mantén para hablar"
    }
    Box(
        Modifier
            .size(48.dp)
            .semantics { contentDescription = label }
            .pointerInput(chat.threadId) {
                detectTapGestures(onPress = {
                    val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    if (!granted) { askMic.launch(Manifest.permission.RECORD_AUDIO); return@detectTapGestures }
                    walkie.press(chat)
                    tryAwaitRelease()
                    walkie.release()
                })
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            MicIcon,
            contentDescription = null,
            tint = if (listening) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
        )
    }
    if (mine && state.problem != null) {
        androidx.compose.runtime.LaunchedEffect(state.problem) {
            android.widget.Toast.makeText(context, state.problem, android.widget.Toast.LENGTH_SHORT).show()
        }
    }
}

/** The Material microphone glyph, drawn here so the app does not pull in the whole extended icon set for one icon. */
private val MicIcon: androidx.compose.ui.graphics.vector.ImageVector by lazy {
    androidx.compose.ui.graphics.vector.ImageVector.Builder("Mic", 24.dp, 24.dp, 24f, 24f).addPath(
        pathData = androidx.compose.ui.graphics.vector.addPathNodes(
            "M12,14c1.66,0 2.99,-1.34 2.99,-3L15,5c0,-1.66 -1.34,-3 -3,-3S9,3.34 9,5v6c0,1.66 1.34,3 3,3zM17.3,11c0,3 -2.54,5.1 -5.3,5.1S6.7,14 6.7,11H5c0,3.41 2.72,6.23 6,6.72V21h2v-3.28c3.28,-0.48 6,-3.3 6,-6.72h-1.7z",
        ),
        fill = androidx.compose.ui.graphics.SolidColor(androidx.compose.ui.graphics.Color.Black),
    ).build()
}
