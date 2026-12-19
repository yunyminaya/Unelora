package com.unelora.companion.live

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import com.unelora.companion.Session
import com.unelora.companion.core.ChatRef
import com.unelora.companion.core.CompanionState
import com.unelora.companion.core.PhoneOrders
import com.unelora.companion.core.Walkie
import com.unelora.companion.phone.PhoneHands
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.delay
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
class WalkieController(private val context: Context, private val scope: CoroutineScope, private val session: Session, private val phone: PhoneHands) {
    private val _ui = MutableStateFlow(WalkieUi())
    val ui: StateFlow<WalkieUi> = _ui.asStateFlow()

    private var recognizer: SpeechRecognizer? = null
    private var chat: ChatRef? = null
    private var waitJob: Job? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false

    val available: Boolean get() = SpeechRecognizer.isRecognitionAvailable(context)

    fun press(target: ChatRef) {
        stopSpeaking()
        waitJob?.cancel()
        chat = target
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

    fun release() {
        if (_ui.value.stage == WalkieStage.Listening) recognizer?.stopListening()
    }

    fun cancel() {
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
            val words = if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) "No te oí. Mantén el botón y habla."
            else if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) "Unelora no tiene permiso para el micrófono."
            else "El reconocimiento de voz falló."
            _ui.value = WalkieUi(problem = words, threadId = chat?.threadId)
        }
        override fun onResults(results: Bundle?) {
            val text = best(results)?.trim().orEmpty()
            val target = chat
            if (text.isEmpty() || target == null) {
                _ui.value = WalkieUi(problem = "No te oí. Mantén el botón y habla.", threadId = target?.threadId)
                return
            }
            val order = PhoneOrders.named(text) ?: return send(target, text)
            _ui.value = WalkieUi(WalkieStage.Waiting, target.threadId, heard = text)
            waitJob = scope.launch { speak(phone.obey(order).said) }
        }
    }

    private fun best(bundle: Bundle?): String? = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()

    private fun send(target: ChatRef, text: String) {
        val baseline = session.ui.value.state.messages(target.threadId).mapTo(HashSet()) { it.id }
        session.send(target, text)
        _ui.value = WalkieUi(WalkieStage.Waiting, target.threadId, heard = text)
        waitJob = scope.launch {
            // The bot's reply has settled once it stopped working and wrote something new, or asked a question.
            val progress = launch { sayProgress(target, baseline) }
            val reply = withTimeoutOrNull(WAIT_MS) {
                session.ui.map { reply(it.state, target, baseline) }.first { it != null }
            }
            progress.cancel()
            if (reply == null) {
                _ui.value = WalkieUi(problem = "La respuesta tarda; queda en el chat.", threadId = target.threadId)
                return@launch
            }
            speak(Walkie.speakable(reply))
        }
    }

    private suspend fun sayProgress(target: ChatRef, baseline: Set<String>) {
        var said: String? = null
        while (true) {
            delay(Walkie.PROGRESS_GAP_MS)
            val words = Walkie.progress(session.ui.value.state.messages(target.threadId), baseline, said) ?: continue
            said = words
            withVoice { it.speak(words, TextToSpeech.QUEUE_FLUSH, null, PROGRESS) }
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
        val threadId = _ui.value.threadId
        _ui.value = WalkieUi(WalkieStage.Speaking, threadId)
        val parts = Walkie.utterances(text)
        withVoice({ _ui.value = WalkieUi(problem = "Este teléfono no tiene voz para leer la respuesta.", threadId = threadId) }) { engine ->
            parts.forEachIndexed { index, part ->
                engine.speak(part, if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, if (index == parts.lastIndex) LAST else "w$index")
            }
        }
    }

    private fun withVoice(missing: () -> Unit = {}, speak: (TextToSpeech) -> Unit) {
        fun go(engine: TextToSpeech) {
            engine.language = Locale.getDefault()
            speak(engine)
        }
        val engine = tts
        if (engine != null && ttsReady) return go(engine)
        tts = TextToSpeech(context) { status ->
            ttsReady = status == TextToSpeech.SUCCESS
            val ready = tts ?: return@TextToSpeech
            if (!ttsReady) { missing(); return@TextToSpeech }
            ready.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) { if (utteranceId == LAST) _ui.value = WalkieUi() }
                @Deprecated("Deprecated in Java") override fun onError(utteranceId: String?) { if (utteranceId != PROGRESS) _ui.value = WalkieUi() }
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
        const val PROGRESS = "walkie-progress"
    }
}
