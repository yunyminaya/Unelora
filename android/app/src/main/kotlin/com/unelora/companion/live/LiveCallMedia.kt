package com.unelora.companion.live

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import com.unelora.companion.core.LiveCallAudioRoute
import com.unelora.companion.core.LiveCallDataEvent
import com.unelora.companion.core.LiveCallMediaException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.withTimeoutOrNull
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

/** What the media layer reports; the controller turns each into a machine event. */
sealed interface LiveCallMediaEvent {
    data object Connected : LiveCallMediaEvent
    data object ChannelOpen : LiveCallMediaEvent
    data object ChannelClosed : LiveCallMediaEvent
    data class Data(val event: LiveCallDataEvent) : LiveCallMediaEvent
    data class Failed(val message: String) : LiveCallMediaEvent
    /** Another app or a phone call took the audio. */
    data object Interrupted : LiveCallMediaEvent
}

/**
 * One call's WebRTC: the microphone track, the `oai-events` channel and the audio routing. It decides nothing (that
 * is [com.unelora.companion.core.LiveCallMachine]); it only does what it is told and reports what happened.
 *
 * Better than the iPhone on one point: the microphone uses the platform's voice-communication source with hardware
 * echo cancellation and noise suppression, plus WebRTC's own, so a person can talk over the bot on the loudspeaker
 * without the bot hearing itself.
 */
class LiveCallMedia(private val context: Context) {
    private val _events = MutableSharedFlow<LiveCallMediaEvent>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val events: SharedFlow<LiveCallMediaEvent> = _events

    private val audio = context.getSystemService(AudioManager::class.java)
    private var peer: PeerConnection? = null
    private var channel: DataChannel? = null
    private var track: AudioTrack? = null
    private var source: org.webrtc.AudioSource? = null
    private val iceDone = CompletableDeferred<Unit>()
    private var focus: AudioFocusRequest? = null
    private var previousMode = AudioManager.MODE_NORMAL
    private var speaker = true
    @Volatile private var closed = false

    /** Audio set up, microphone added, channel created before the offer, ICE gathered (10 s at most). */
    suspend fun createOffer(): String {
        takeAudio()
        val config = PeerConnection.RTCConfiguration(emptyList()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            // Gather once and send the whole offer: the computer posts it unchanged and there is no trickle path.
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
        }
        val pc = factory(context).createPeerConnection(config, observer)
            ?: throw LiveCallMediaException.OfferFailed("WebRTC no pudo empezar.")
        peer = pc
        val constraints = MediaConstraints().apply {
            optional += MediaConstraints.KeyValuePair("googEchoCancellation", "true")
            optional += MediaConstraints.KeyValuePair("googNoiseSuppression", "true")
            optional += MediaConstraints.KeyValuePair("googAutoGainControl", "true")
            optional += MediaConstraints.KeyValuePair("googHighpassFilter", "true")
        }
        val src = factory(context).createAudioSource(constraints).also { source = it }
        val mic = factory(context).createAudioTrack("mic", src).also { track = it }
        pc.addTrack(mic, listOf("call")) ?: throw LiveCallMediaException.OfferFailed("No se pudo añadir el micrófono.")
        // Before the offer, on purpose: the offer must carry the m=application line.
        channel = pc.createDataChannel("oai-events", DataChannel.Init())?.also { it.registerObserver(channelObserver(it)) }
            ?: throw LiveCallMediaException.OfferFailed("No se pudo crear el canal de eventos.")
        val offer = sdp { pc.createOffer(it, MediaConstraints().apply { mandatory += MediaConstraints.KeyValuePair("OfferToReceiveAudio", "true") }) }
        unit { pc.setLocalDescription(it, offer) }
        withTimeoutOrNull(10_000) { iceDone.await() }
        return pc.localDescription?.description ?: throw LiveCallMediaException.OfferFailed("No hay descripción local.")
    }

    suspend fun accept(answer: String) {
        val pc = peer ?: throw LiveCallMediaException.AnswerRejected("La llamada ya se cerró.")
        try {
            unit { pc.setRemoteDescription(it, SessionDescription(SessionDescription.Type.ANSWER, answer)) }
        } catch (error: LiveCallMediaException) {
            throw LiveCallMediaException.AnswerRejected(error.message.orEmpty())
        }
    }

    fun setMuted(muted: Boolean) { track?.setEnabled(!muted) }

    /** The Speaker setting; a headset still takes the call (the same rule as the iPhone). */
    fun setSpeaker(on: Boolean) {
        speaker = on
        route()
    }

    fun sendClose() {
        val bytes = LiveCallDataEvent.CLOSE_COMMAND.toByteArray()
        runCatching { channel?.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), false)) }
    }

    fun close() {
        if (closed) return
        closed = true
        runCatching { channel?.unregisterObserver(); channel?.close(); channel?.dispose() }
        runCatching { peer?.close(); peer?.dispose() }
        runCatching { source?.dispose() }
        channel = null; peer = null; track = null; source = null
        releaseAudio()
    }

    private fun takeAudio() {
        previousMode = audio.mode
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(
                android.media.AudioAttributes.Builder()
                    .setUsage(android.media.AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { change ->
                // A phone call, or another app that needs the microphone: hang up, as the iPhone does.
                if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) emit(LiveCallMediaEvent.Interrupted)
            }
            .build()
        focus = request
        audio.requestAudioFocus(request)
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        route()
    }

    private fun releaseAudio() {
        if (Build.VERSION.SDK_INT >= 31) runCatching { audio.clearCommunicationDevice() }
        else @Suppress("DEPRECATION") runCatching { audio.isSpeakerphoneOn = false }
        audio.mode = previousMode
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
    }

    private fun route() {
        if (closed) return
        if (Build.VERSION.SDK_INT >= 31) {
            val devices = audio.availableCommunicationDevices
            val choice = LiveCallAudioRoute.choose(speaker, devices.map(::output))
            devices.firstOrNull { output(it) == choice }?.let { runCatching { audio.setCommunicationDevice(it) } }
        } else {
            val outputs = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map(::output) + LiveCallAudioRoute.Output.Earpiece
            @Suppress("DEPRECATION")
            audio.isSpeakerphoneOn = LiveCallAudioRoute.choose(speaker, outputs) == LiveCallAudioRoute.Output.Speaker
        }
    }

    private fun output(device: AudioDeviceInfo): LiveCallAudioRoute.Output = when (device.type) {
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> LiveCallAudioRoute.Output.WiredHeadset
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> LiveCallAudioRoute.Output.BluetoothHeadset
        AudioDeviceInfo.TYPE_USB_HEADSET -> LiveCallAudioRoute.Output.UsbHeadset
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> LiveCallAudioRoute.Output.Earpiece
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> LiveCallAudioRoute.Output.Speaker
        else -> when {
            Build.VERSION.SDK_INT >= 31 && (device.type == AudioDeviceInfo.TYPE_BLE_HEADSET || device.type == AudioDeviceInfo.TYPE_BLE_SPEAKER) -> LiveCallAudioRoute.Output.BluetoothLe
            Build.VERSION.SDK_INT >= 28 && device.type == AudioDeviceInfo.TYPE_HEARING_AID -> LiveCallAudioRoute.Output.HearingAid
            else -> LiveCallAudioRoute.Output.Other
        }
    }

    private fun emit(event: LiveCallMediaEvent) {
        if (!closed) _events.tryEmit(event)
    }

    private fun channelObserver(dc: DataChannel) = object : DataChannel.Observer {
        override fun onBufferedAmountChange(previousAmount: Long) {}
        override fun onStateChange() {
            when (runCatching { dc.state() }.getOrNull()) {
                DataChannel.State.OPEN -> emit(LiveCallMediaEvent.ChannelOpen)
                DataChannel.State.CLOSED -> emit(LiveCallMediaEvent.ChannelClosed)
                else -> {}
            }
        }
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (buffer.binary) return
            val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
            LiveCallDataEvent.parse(String(bytes))?.let { emit(LiveCallMediaEvent.Data(it)) }
        }
    }

    private val observer = object : PeerConnection.Observer {
        override fun onSignalingChange(state: PeerConnection.SignalingState?) {}
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) iceDone.complete(Unit)
        }
        override fun onIceCandidate(candidate: IceCandidate?) {}
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) {}
        override fun onAddStream(stream: MediaStream?) {}
        override fun onRemoveStream(stream: MediaStream?) {}
        override fun onDataChannel(channel: DataChannel?) {}
        override fun onRenegotiationNeeded() {}
        override fun onAddTrack(receiver: RtpReceiver?, streams: Array<out MediaStream>?) {}
        override fun onConnectionChange(state: PeerConnection.PeerConnectionState?) {
            // `connected` clears the connect timeout; `disconnected` can recover; `failed` cannot.
            when (state) {
                PeerConnection.PeerConnectionState.CONNECTED -> emit(LiveCallMediaEvent.Connected)
                PeerConnection.PeerConnectionState.FAILED -> emit(LiveCallMediaEvent.Failed("Se perdió la conexión con OpenAI."))
                else -> {}
            }
        }
    }

    private suspend fun sdp(start: (SdpObserver) -> Unit): SessionDescription = suspendCoroutine { cont ->
        start(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) = cont.resume(description)
            override fun onCreateFailure(error: String?) = cont.resumeWith(Result.failure(LiveCallMediaException.OfferFailed(error ?: "Sin oferta.")))
            override fun onSetSuccess() {}
            override fun onSetFailure(error: String?) {}
        })
    }

    private suspend fun unit(start: (SdpObserver) -> Unit): Unit = suspendCoroutine { cont ->
        start(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription?) {}
            override fun onCreateFailure(error: String?) {}
            override fun onSetSuccess() = cont.resume(Unit)
            override fun onSetFailure(error: String?) = cont.resumeWith(Result.failure(LiveCallMediaException.OfferFailed(error ?: "Descripción rechazada.")))
        })
    }

    companion object {
        @Volatile private var shared: PeerConnectionFactory? = null

        /** One factory per process; the audio module uses the voice-communication source with echo cancellation. */
        fun factory(context: Context): PeerConnectionFactory = shared ?: synchronized(this) {
            shared ?: run {
                val app = context.applicationContext
                PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions())
                val adm = JavaAudioDeviceModule.builder(app)
                    .setAudioSource(android.media.MediaRecorder.AudioSource.VOICE_COMMUNICATION)
                    .setUseHardwareAcousticEchoCanceler(JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported())
                    .setUseHardwareNoiseSuppressor(JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported())
                    .createAudioDeviceModule()
                PeerConnectionFactory.builder().setAudioDeviceModule(adm).createPeerConnectionFactory().also { shared = it }
            }
        }
    }
}
