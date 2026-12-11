package com.unelora.companion.live

import android.content.Context
import android.util.Log
import com.unelora.companion.Session
import com.unelora.companion.core.CompanionClient
import com.unelora.companion.core.LiveCallDataEvent
import com.unelora.companion.core.LiveCallMachine
import com.unelora.companion.core.LiveCallMachine.Effect
import com.unelora.companion.core.LiveCallMachine.Event
import com.unelora.companion.core.LiveCallNotice
import com.unelora.companion.core.LiveCallState
import com.unelora.companion.core.LiveCallStatus
import com.unelora.companion.core.LiveCaptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the call bar draws. */
data class LiveCallUi(
    val phase: LiveCallMachine.Phase = LiveCallMachine.Phase.Idle,
    val connecting: Boolean = false,
    val elapsedSeconds: Long? = null,
    val captions: LiveCaptions = LiveCaptions(),
    val muted: Boolean = false,
    val speaker: Boolean = true,
)

/**
 * The phone's half of a Live call, the Android port of the iPhone's LiveCallController: it forwards everything that
 * happens to [LiveCallMachine] and carries out the effects it returns. The computer owns the call; this owns only
 * the microphone, the speaker and the captions.
 */
class LiveCallController(private val context: Context, private val scope: CoroutineScope, private val session: Session) {
    private val machine = LiveCallMachine()
    private val prefs = context.getSharedPreferences("companion.prefs", Context.MODE_PRIVATE)
    private val _ui = MutableStateFlow(LiveCallUi(speaker = prefs.getBoolean(SPEAKER_KEY, true)))
    val ui: StateFlow<LiveCallUi> = _ui.asStateFlow()

    private var media: LiveCallMedia? = null
    private var mediaJob: Job? = null
    private var startJob: Job? = null
    private var connectTimeout: Job? = null
    private var endTimeout: Job? = null
    private var clock: Job? = null
    private var closing: Pair<LiveCallMedia, Job>? = null

    /** The one-time notice that a call sends the person's voice to OpenAI. Shown before the first call only. */
    val disclosureDue: Boolean get() = !prefs.getBoolean(DISCLOSURE_KEY, false)
    fun acceptDisclosure() = prefs.edit().putBoolean(DISCLOSURE_KEY, true).apply()

    init {
        scope.launch {
            session.ui.map { it.state.liveCall }.distinctUntilChanged().drop(1).collect { dispatch(Event.ServerCall(it)) }
        }
        session.liveHooks = object : Session.LiveHooks {
            // Before the phone leaves this computer: hang up while the session still talks to it.
            override fun leavingComputer() { dispatch(Event.HangUp); dispatch(Event.Dismiss) }
            override fun signedOut() = dispatch(Event.SignedOut)
        }
    }

    fun start(botId: String, botName: String, threadId: String) = dispatch(Event.Start(LiveCallMachine.Target(botId, botName, threadId)))
    /** The person said no to the microphone: the bar says so, with no Try again. */
    fun micDenied(botId: String, botName: String, threadId: String) {
        dispatch(Event.Start(LiveCallMachine.Target(botId, botName, threadId)))
        startJob?.cancel()
        dispatch(Event.MicDenied)
    }
    fun hangUp() = dispatch(Event.HangUp)
    fun retry() = dispatch(Event.Retry)
    fun dismiss() = dispatch(Event.Dismiss)
    fun leaveForeground() = dispatch(Event.LeaveForeground)
    fun allowsStart(threadId: String) = machine.allowsStart(threadId)
    fun concerns(threadId: String) = machine.concerns(threadId)
    fun remoteCall(line: LiveCallState?, threadId: String) = machine.remoteCall(line, threadId)

    fun toggleMute() {
        val muted = !_ui.value.muted
        media?.setMuted(muted)
        _ui.update { it.copy(muted = muted) }
    }

    fun toggleSpeaker() {
        val on = !_ui.value.speaker
        prefs.edit().putBoolean(SPEAKER_KEY, on).apply()
        media?.setSpeaker(on)
        _ui.update { it.copy(speaker = on) }
    }

    private fun dispatch(event: Event) {
        val effects = machine.handle(event)
        Log.i(TAG, "live call: ${event.javaClass.simpleName} -> ${machine.phase.javaClass.simpleName}")
        effects.forEach(::run)
        _ui.update { it.copy(phase = machine.phase, connecting = machine.isConnecting) }
    }

    private fun run(effect: Effect) {
        when (effect) {
            is Effect.Begin -> begin(effect.target)
            // Its POST runs on to the computer's answer (see begin), and a redial waits for that start to finish.
            Effect.AbortStart -> startJob?.cancel()
            is Effect.CloseMedia -> closeMedia(effect.sendClose)
            is Effect.EndOnServer -> {
                // To the computer that holds the call: leaving a computer replaces the client right after this.
                val client = session.liveClient()
                scope.launch {
                    withContext(NonCancellable) { runCatching { client?.endLiveCall(effect.callId) } }
                    dispatch(Event.Ended)
                }
            }
            Effect.AwaitEnd -> {
                endTimeout?.cancel()
                endTimeout = scope.launch { delay(END_TIMEOUT_MS); dispatch(Event.EndTimedOut) }
            }
            is Effect.AwaitMedia -> {
                connectTimeout?.cancel()
                connectTimeout = scope.launch { delay(LiveCallMachine.CONNECT_TIMEOUT_MS); dispatch(Event.ConnectTimedOut(effect.callId)) }
            }
            Effect.StartClock -> startClock()
        }
    }

    private fun begin(target: LiveCallMachine.Target) {
        val previous = startJob
        previous?.cancel()
        startJob = scope.launch {
            val client = session.liveClient()
            if (client == null) {
                dispatch(Event.StartFailed(LiveCallNotice.Unreachable("Esta computadora no está conectada.")))
                return@launch
            }
            finishClosing()
            val call = LiveCallMedia(context)
            media = call
            observe(call)
            var created: String? = null
            try {
                val offer = call.createOffer()
                previous?.join()
                // Not cancelled by a hang-up: the computer may already have made the call, and it would hold the
                // line until its idle timer. Run to the answer; the catch ends whatever a 201 created.
                val start = withContext(NonCancellable) { client.startLiveCall(target.botId, target.threadId, offer) }
                created = start.call.callId
                if (!isActive) throw CancellationException()
                if (start.call.status == LiveCallStatus.Ended) {
                    dispatch(Event.Started(start.call))
                    return@launch
                }
                call.accept(start.transport.sdp)
                call.setSpeaker(_ui.value.speaker)
                call.setMuted(_ui.value.muted)
                dispatch(Event.Started(start.call))
                session.ui.value.state.liveCall?.let { dispatch(Event.ServerCall(it)) }
            } catch (error: Throwable) {
                created?.let { id ->
                    dispatch(Event.StartAbandoned(id))
                    withContext(NonCancellable) { runCatching { client.endLiveCall(id) } }
                }
                if (error is CancellationException) return@launch
                Log.w(TAG, "live call: start failed (${error.javaClass.simpleName})")
                dispatch(Event.StartFailed(LiveCallNotice.forStartFailure(error) { session.ui.value.state.bot(it)?.name }))
            }
        }
    }

    private fun observe(call: LiveCallMedia) {
        mediaJob?.cancel()
        mediaJob = scope.launch {
            call.events.collect { event ->
                when (event) {
                    LiveCallMediaEvent.Connected -> mediaConnected(Event.MediaConnected)
                    LiveCallMediaEvent.ChannelOpen -> mediaConnected(Event.ChannelOpened)
                    LiveCallMediaEvent.ChannelClosed -> dispatch(Event.ChannelClosed)
                    LiveCallMediaEvent.Interrupted -> dispatch(Event.Interrupted)
                    is LiveCallMediaEvent.Failed -> dispatch(Event.MediaFailed)
                    is LiveCallMediaEvent.Data -> when (val data = event.event) {
                        is LiveCallDataEvent.InputTranscript -> _ui.update { it.copy(captions = it.captions.append(data.delta, LiveCaptions.Speaker.User)) }
                        is LiveCallDataEvent.OutputTranscript -> _ui.update { it.copy(captions = it.captions.append(data.delta, LiveCaptions.Speaker.Voice)) }
                        is LiveCallDataEvent.Closed -> dispatch(Event.ChannelClosed)
                        // Appends still pending when the session closes produce errors; none is a reason to hang up.
                        else -> {}
                    }
                }
            }
        }
    }

    private fun mediaConnected(event: Event) {
        connectTimeout?.cancel()
        connectTimeout = null
        dispatch(event)
    }

    private fun closeMedia(sendClose: Boolean) {
        endTimeout?.cancel(); endTimeout = null
        connectTimeout?.cancel(); connectTimeout = null
        clock?.cancel(); clock = null
        _ui.update { it.copy(captions = LiveCaptions(), muted = false, elapsedSeconds = null) }
        val call = media ?: return
        media = null
        call.setMuted(true)
        mediaJob?.cancel(); mediaJob = null
        if (sendClose) {
            // Give the close a moment to leave before the transport goes.
            finishClosing()
            call.sendClose()
            closing = call to scope.launch { delay(CLOSE_GRACE_MS); finishClosing() }
        } else {
            call.close()
        }
    }

    private fun finishClosing() {
        val (call, grace) = closing ?: return
        closing = null
        grace.cancel()
        call.close()
    }

    private fun startClock() {
        val from = System.currentTimeMillis()
        clock?.cancel()
        _ui.update { it.copy(elapsedSeconds = 0) }
        clock = scope.launch {
            while (isActive) {
                delay(1_000)
                _ui.update { it.copy(elapsedSeconds = (System.currentTimeMillis() - from) / 1_000) }
            }
        }
    }

    private companion object {
        const val TAG = "Unelora"
        const val END_TIMEOUT_MS = 8_000L
        const val CLOSE_GRACE_MS = 600L
        const val SPEAKER_KEY = "companion.prefs.liveSpeaker"
        const val DISCLOSURE_KEY = "companion.prefs.liveDisclosureShown"
    }
}

/** The bar's words for why a call is not running, in Spanish; the classification is in core and tested there. */
fun LiveCallNotice.text(): String = when (this) {
    LiveCallNotice.MicDenied -> "Unelora no tiene permiso para usar el micrófono. Actívalo en Ajustes."
    LiveCallNotice.NeedsKey -> "La computadora no tiene clave de voz. Añádela en la computadora."
    is LiveCallNotice.Busy -> "Ya hay una llamada en curso" + (botName?.let { " con $it" } ?: "") + " desde ${clientName(client)}."
    is LiveCallNotice.Unreachable -> "No llegó a la computadora. $detail"
    is LiveCallNotice.Refused -> message
    is LiveCallNotice.CouldNotStart -> "No se pudo empezar la llamada. $detail"
    LiveCallNotice.Dropped -> "Se cortó la llamada."
    LiveCallNotice.AudioNeverConnected -> "El audio no llegó a conectar."
    LiveCallNotice.Ended -> "Llamada terminada."
    LiveCallNotice.EndedIdle -> "Llamada terminada por inactividad."
    LiveCallNotice.EndedExpired -> "La llamada llegó a su tiempo máximo."
    LiveCallNotice.EndedContent -> "OpenAI terminó la llamada por su contenido."
    LiveCallNotice.EndedDeleted -> "El bot o el chat se borró."
    LiveCallNotice.EndedShutdown -> "La computadora se está cerrando."
    is LiveCallNotice.SignedOut -> message ?: "Este teléfono ya no está emparejado con la computadora."
    is LiveCallNotice.EndedWithError -> message
}

fun clientName(client: String): String = when (client) {
    "desktop" -> "la computadora"
    "ios" -> "un iPhone"
    "android" -> "un Android"
    else -> "otro dispositivo"
}
