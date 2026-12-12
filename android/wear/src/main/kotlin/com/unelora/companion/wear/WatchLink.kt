package com.unelora.companion.wear

import android.content.Context
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataItem
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.unelora.companion.core.WatchCommand
import com.unelora.companion.core.WatchResult
import com.unelora.companion.core.WatchSnapshot
import com.unelora.companion.core.WatchWire
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.tasks.await
import java.util.UUID

/** The watch's side of the Data Layer: reads the phone's snapshot and hands commands to the phone to run. */
class WatchLink(private val context: Context) : DataClient.OnDataChangedListener, MessageClient.OnMessageReceivedListener {
    private val data = Wearable.getDataClient(context)
    private val messages = Wearable.getMessageClient(context)
    private val nodes = Wearable.getNodeClient(context)

    private val _snapshot = MutableStateFlow<WatchSnapshot?>(null)
    val snapshot: StateFlow<WatchSnapshot?> = _snapshot.asStateFlow()

    private val _note = MutableStateFlow<String?>(null)
    val note: StateFlow<String?> = _note.asStateFlow()

    private var pending: String? = null
    private var pendingSpeaks = false

    fun start() {
        data.addListener(this)
        messages.addListener(this)
    }

    fun stop() {
        data.removeListener(this)
        messages.removeListener(this)
    }

    suspend fun load() {
        val items = runCatching { data.dataItems.await() }.getOrNull() ?: return
        try {
            items.forEach { item -> read(item) }
        } finally {
            items.release()
        }
        refresh()
    }

    suspend fun refresh() = send(WatchCommand(UUID.randomUUID().toString(), WatchCommand.REFRESH), quiet = true)

    suspend fun send(command: WatchCommand, quiet: Boolean = false) {
        val nearby = runCatching { nodes.connectedNodes.await() }.getOrDefault(emptyList())
        if (nearby.isEmpty()) {
            if (!quiet) _note.value = "El teléfono no está cerca."
            return
        }
        if (!quiet) {
            pending = command.id
            pendingSpeaks = command.speak == true
            _note.value = "Enviando…"
        }
        val sent = nearby.count { node ->
            runCatching { messages.sendMessage(node.id, WatchWire.COMMAND_PATH, WatchWire.encode(command)).await() }.isSuccess
        }
        if (sent == 0 && !quiet) _note.value = "No llegó al teléfono."
    }

    fun clearNote() {
        _note.value = null
    }

    override fun onDataChanged(events: DataEventBuffer) {
        for (event in events) {
            if (event.type == DataEvent.TYPE_CHANGED) read(event.dataItem)
        }
    }

    private var tts: android.speech.tts.TextToSpeech? = null

    /** The bot's settled reply, sent by the phone after a message spoken on the watch: shown, and read aloud. */
    private fun speak(spoken: com.unelora.companion.core.WatchSpoken) {
        _note.value = listOf(spoken.agent, spoken.text).filter { it.isNotBlank() }.joinToString(": ").take(300)
        val parts = com.unelora.companion.core.Walkie.utterances(spoken.text)
        fun go(engine: android.speech.tts.TextToSpeech) = parts.forEachIndexed { i, part ->
            engine.speak(part, if (i == 0) android.speech.tts.TextToSpeech.QUEUE_FLUSH else android.speech.tts.TextToSpeech.QUEUE_ADD, null, "r$i")
        }
        tts?.let { return go(it) }
        var engine: android.speech.tts.TextToSpeech? = null
        engine = android.speech.tts.TextToSpeech(context) { status ->
            // A watch with no voice engine still shows the reply.
            if (status == android.speech.tts.TextToSpeech.SUCCESS) engine?.let { tts = it; go(it) }
        }
    }

    override fun onMessageReceived(event: MessageEvent) {
        if (event.path == WatchWire.SPOKEN_PATH) {
            WatchWire.spoken(event.data)?.let(::speak)
            return
        }
        if (event.path != WatchWire.RESULT_PATH) return
        val result = WatchWire.result(event.data) ?: return
        if (result.id != pending) return
        pending = null
        val spoke = pendingSpeaks
        _note.value = when (result.outcome) {
            WatchResult.DONE -> if (result.of > 1) "Llegó a ${result.reached} de ${result.of}." else if (spoke) "Enviado. Te leo la respuesta cuando llegue." else "Listo."
            WatchResult.GONE -> "Eso ya no está abierto."
            else -> "No se pudo. Abre Unelora en el teléfono."
        }
    }

    private fun read(item: DataItem) {
        if (item.uri.path != WatchWire.SNAPSHOT_PATH) return
        val bytes = DataMapItem.fromDataItem(item).dataMap.getByteArray(SNAPSHOT_KEY) ?: return
        WatchWire.snapshot(bytes)?.let { _snapshot.value = it }
    }

    private companion object {
        const val SNAPSHOT_KEY = "snapshot"
    }
}
