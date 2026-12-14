package com.unelora.companion.live

import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import com.unelora.companion.Session
import com.unelora.companion.core.ChatRef
import com.unelora.companion.core.CompanionState
import com.unelora.companion.core.Walkie
import com.unelora.companion.glasses.GlassesDisplay
import com.unelora.companion.glasses.PeopleStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale

/** Hold to talk: where the walkie is, for the composer's button. */
enum class WalkieStage { Idle, Listening, Waiting, Speaking }

data class WalkieUi(val stage: WalkieStage = WalkieStage.Idle, val threadId: String? = null, val heard: String = "", val problem: String? = null)

/**
 * The Android port of the iPhone's walkie: hold the button and speak, let go and the words go to the chat, then the
 * bot's settled reply is read aloud. Recognition and speech are the phone's own (on-device where the phone offers
 * it); only the typed text reaches the computer, the same as typing it. No OpenAI key and no call needed.
 */
class WalkieController(private val context: Context, private val scope: CoroutineScope, private val session: Session) {
    private val _ui = MutableStateFlow(WalkieUi())
    val ui: StateFlow<WalkieUi> = _ui.asStateFlow()

    private val _continuous = MutableStateFlow(false)
    val continuous: StateFlow<Boolean> = _continuous.asStateFlow()
    private var continuousTarget: ChatRef? = null
    private var continuousFrame: (suspend () -> ByteArray?)? = null
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var restartJob: Job? = null

    private var recognizer: SpeechRecognizer? = null
    private var chat: ChatRef? = null
    private var waitJob: Job? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false

    val available: Boolean get() = SpeechRecognizer.isRecognitionAvailable(context)

    fun press(target: ChatRef) {
        stopSpeaking()
        waitJob?.cancel()
        startListening(target)
    }

    @Suppress("DEPRECATION")
    private fun useGlassesAudio() {
        try {
            audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
            audioManager.startBluetoothSco()
            audioManager.isBluetoothScoOn = true
        } catch (_: Exception) {
        }
    }

    @Suppress("DEPRECATION")
    private fun restoreAudio() {
        try {
            audioManager.stopBluetoothSco()
            audioManager.isBluetoothScoOn = false
            audioManager.mode = AudioManager.MODE_NORMAL
        } catch (_: Exception) {
        }
    }

    private fun startListening(target: ChatRef) {
        chat = target
        useGlassesAudio()
        val rec = recognizer ?: SpeechRecognizer.createSpeechRecognizer(context).also { recognizer = it }
        rec.setRecognitionListener(listener)
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        }
        _ui.value = WalkieUi(WalkieStage.Listening, target.threadId)
        rec.startListening(intent)
    }

    fun startContinuous(target: ChatRef, frame: (suspend () -> ByteArray?)? = null) {
        if (_continuous.value) return
        _continuous.value = true
        continuousTarget = target
        continuousFrame = frame
        waitJob?.cancel()
        restartJob?.cancel()
        startListening(target)
    }

    fun stopContinuous() {
        restoreAudio()
        _continuous.value = false
        continuousTarget = null
        continuousFrame = null
        restartJob?.cancel()
        restartJob = null
        recognizer?.cancel()
        waitJob?.cancel()
        stopSpeaking()
        _ui.value = WalkieUi()
    }

    private fun restartSoon(target: ChatRef) {
        if (!_continuous.value) return
        restartJob?.cancel()
        restartJob = scope.launch {
            delay(350)
            if (_continuous.value && continuousTarget?.threadId == target.threadId) startListening(target)
        }
    }

    fun release() {
        if (_ui.value.stage == WalkieStage.Listening) recognizer?.stopListening()
    }

    fun cancel() {
        restoreAudio()
        _continuous.value = false
        continuousTarget = null
        continuousFrame = null
        restartJob?.cancel()
        restartJob = null
        recognizer?.cancel()
        waitJob?.cancel()
        stopSpeaking()
        _ui.value = WalkieUi()
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onPartialResults(partial: Bundle?) {
            best(partial)?.let { heard -> _ui.value = _ui.value.copy(heard = heard) }
        }
        override fun onError(error: Int) {
            chat?.let { if (_continuous.value) { restartSoon(it); return } }
            val words = if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) "No te oí. Mantén el botón y habla."
            else if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) "Unelora no tiene permiso para el micrófono."
            else "El reconocimiento de voz falló."
            _ui.value = WalkieUi(problem = words, threadId = chat?.threadId)
        }
        override fun onResults(results: Bundle?) {
            val text = best(results)?.trim().orEmpty()
            val target = chat
            if (text.isEmpty() || target == null) {
                if (_continuous.value && target != null) { restartSoon(target); return }
                _ui.value = WalkieUi(problem = "No te oí. Mantén el botón y habla.", threadId = target?.threadId)
                return
            }
            send(target, text)
        }
    }

    private fun best(bundle: Bundle?): String? = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()

    private fun send(target: ChatRef, text: String) {
        val baseline = session.ui.value.state.messages(target.threadId).mapTo(HashSet()) { it.id }
        val continuousNow = _continuous.value
        val frameSource = continuousFrame
        _ui.value = WalkieUi(WalkieStage.Waiting, target.threadId, heard = text)
        waitJob = scope.launch {
            if (continuousNow && frameSource != null) {
                val photo = runCatching { frameSource.invoke() }.getOrNull()
                val images = ArrayList<Pair<String, ByteArray>>()
                if (photo != null && photo.isNotEmpty()) images.add("Glasses.jpg" to photo)
                val people = PeopleStore.list(context)
                people.take(8).forEach { person ->
                    runCatching { images.add("Persona-${person.name}.jpg" to person.file.readBytes()) }
                }
                var outgoing = text
                if (people.isNotEmpty()) {
                    outgoing += "\n\n(Si la persona de la primera foto coincide con alguna de las fotos guardadas con su nombre, di su nombre primero.)"
                }
                if (images.size > 1) session.sendWithImages(target, outgoing, images)
                else if (images.size == 1) session.sendWithImage(target, outgoing, images[0].second)
                else session.send(target, outgoing)
            } else {
                session.send(target, text)
            }
            // The bot's reply has settled once it stopped working and wrote something new, or asked a question.
            val reply = withTimeoutOrNull(WAIT_MS) {
                session.ui.map { reply(it.state, target, baseline) }.first { it != null }
            }
            if (reply != null) scope.launch { runCatching { GlassesDisplay.show(Walkie.speakable(reply)) } }
            if (reply == null) {
                _ui.value = WalkieUi(problem = "La respuesta tarda; queda en el chat.", threadId = target.threadId)
                if (_continuous.value) restartSoon(target)
                return@launch
            }
            speak(Walkie.speakable(reply))
        }
    }

    private fun reply(state: CompanionState, target: ChatRef, baseline: Set<String>): String? {
        val busy = when (target) {
            is ChatRef.BotChat -> state.bot(target.bot.id)?.let { bot ->
                bot.tasks?.firstOrNull { it.threadId == target.threadId }?.isWorking ?: bot.working
            } ?: false
            is ChatRef.RoomChat -> state.room(target.room.id)?.let { it.working == true || it.busyBotId != null } ?: false
        }
        if (!busy && !state.streaming[target.threadId].isNullOrEmpty()) return null
        return Walkie.settledReply(state.messages(target.threadId), baseline, busy)
    }

    private fun speak(text: String) {
        useGlassesAudio()
        val threadId = _ui.value.threadId
        _ui.value = WalkieUi(WalkieStage.Speaking, threadId)
        val parts = Walkie.utterances(text)
        fun go(engine: TextToSpeech) {
            engine.language = Locale.getDefault()
            parts.forEachIndexed { index, part ->
                engine.speak(part, if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, if (index == parts.lastIndex) LAST else "w$index")
            }
        }
        val engine = tts
        if (engine != null && ttsReady) return go(engine)
        tts = TextToSpeech(context) { status ->
            ttsReady = status == TextToSpeech.SUCCESS
            val ready = tts ?: return@TextToSpeech
            if (!ttsReady) { _ui.value = WalkieUi(problem = "Este teléfono no tiene voz para leer la respuesta.", threadId = threadId); return@TextToSpeech }
            ready.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) {
                    if (utteranceId == LAST) {
                        val target = continuousTarget
                        if (_continuous.value && target != null) restartSoon(target) else _ui.value = WalkieUi()
                    }
                }
                @Deprecated("Deprecated in Java") override fun onError(utteranceId: String?) {
                    val target = continuousTarget
                    if (_continuous.value && target != null) restartSoon(target) else _ui.value = WalkieUi()
                }
            })
            go(ready)
        }
    }

    private fun stopSpeaking() {
        tts?.stop()
    }

    private companion object {
        const val WAIT_MS = 5 * 60_000L
        const val LAST = "walkie-last"
    }
}
