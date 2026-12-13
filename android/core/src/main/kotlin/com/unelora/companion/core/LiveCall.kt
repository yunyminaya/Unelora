package com.unelora.companion.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// Live calls, the wire half, ported from the iPhone app (ios/Sources/CompanionCore/LiveCall.swift).
// The computer owns the call (server/live-call-controller.ts): it creates the voice session with a key that never
// leaves it, runs every rule, and reports the call over the event stream as `live.call`. The phone owns only its
// microphone, speaker and captions. Nothing here carries a key or a word anyone said.

@Serializable(with = LiveCallStatusSerializer::class)
enum class LiveCallStatus(val wire: String) {
    Connecting("connecting"), Live("live"), Ending("ending"), Ended("ended"),

    /** A status this build has never heard of reads as still running: the computer says `ended` when it is over. */
    Unknown("unknown"),
}

internal object LiveCallStatusSerializer : KSerializer<LiveCallStatus> {
    override val descriptor = PrimitiveSerialDescriptor("LiveCallStatus", PrimitiveKind.STRING)
    override fun deserialize(decoder: Decoder): LiveCallStatus =
        decoder.decodeString().let { raw -> LiveCallStatus.entries.firstOrNull { it.wire == raw } ?: LiveCallStatus.Unknown }
    override fun serialize(encoder: Encoder, value: LiveCallStatus) = encoder.encodeString(value.wire)
}

@Serializable
data class LiveCallState(
    val callId: String,
    val botId: String,
    val threadId: String,
    /** Which app holds the microphone: "desktop", "ios" or "android". Self-declared, so for display only. */
    val client: String = "",
    val voice: String = "",
    /** Epoch milliseconds on the computer's clock. */
    val startedAt: Double = 0.0,
    val status: LiveCallStatus,
    val endReason: String? = null,
    /** Short and user-facing; present when the call ended on a problem. */
    val error: String? = null,
) {
    val isRunning: Boolean get() = status != LiveCallStatus.Ended
}

/** The 201 from `POST /api/live/session`: the call as the computer sees it, and the SDP answer to apply unchanged. */
@Serializable
data class LiveCallStart(val call: LiveCallState, val transport: Transport) {
    @Serializable
    data class Transport(val type: String = "", val sdp: String)
}

/** The two 409s a start can get, kept apart because they carry structure the plain error body drops. */
sealed class LiveCallStartException(message: String) : Exception(message) {
    /** No voice key on the computer. The phone cannot fix that. */
    class NeedsKey(message: String) : LiveCallStartException(message)

    /** Somebody is already on the line; [active] says who. */
    class Busy(val active: LiveCallState, message: String) : LiveCallStartException(message)
}

/** What the media layer can get wrong before or after the computer is involved. */
sealed class LiveCallMediaException(message: String) : Exception(message) {
    class OfferFailed(detail: String) : LiveCallMediaException(detail)
    class AnswerRejected(detail: String) : LiveCallMediaException(detail)
}

@Serializable
internal data class LiveCallEnvelope(val call: LiveCallState? = null)

@Serializable
internal data class LiveCallRefusalBody(val error: String = "", val needsKey: Boolean? = null, val activeCall: LiveCallState? = null)

/**
 * Why a call is not running, classified. The words live in the app; the classification lives here, so it can be
 * tested. Same cases and the same retry rule as the iPhone and the desktop (`endNotice` in src/lib/live-call-media.ts).
 */
sealed interface LiveCallNotice {
    data object MicDenied : LiveCallNotice
    data object NeedsKey : LiveCallNotice
    data class Busy(val client: String, val botName: String?) : LiveCallNotice
    data class Unreachable(val detail: String) : LiveCallNotice
    data class Refused(val message: String) : LiveCallNotice
    data class CouldNotStart(val detail: String) : LiveCallNotice
    data object Dropped : LiveCallNotice
    /** The answer went in but the audio never got through within [LiveCallMachine.CONNECT_TIMEOUT_MS]. */
    data object AudioNeverConnected : LiveCallNotice
    data object Ended : LiveCallNotice
    data object EndedIdle : LiveCallNotice
    data object EndedExpired : LiveCallNotice
    data object EndedContent : LiveCallNotice
    data object EndedDeleted : LiveCallNotice
    data object EndedShutdown : LiveCallNotice
    data class SignedOut(val message: String?) : LiveCallNotice
    data class EndedWithError(val message: String, val dropped: Boolean) : LiveCallNotice

    /** "Try again" after a drop and a failed start only; anything else needs a person to change something first. */
    val canRetry: Boolean
        get() = when (this) {
            is Unreachable, is Refused, is CouldNotStart, Dropped, AudioNeverConnected -> true
            is EndedWithError -> dropped
            else -> false
        }

    companion object {
        /** End reasons that are a drop, as the desktop classifies them. */
        val DROPPED_REASONS = setOf("remote-hangup", "connection-lost", "sideband-lost", "error")

        fun forStartFailure(error: Throwable, botName: (String) -> String?): LiveCallNotice = when (error) {
            is LiveCallStartException.NeedsKey -> NeedsKey
            is LiveCallStartException.Busy -> Busy(error.active.client, botName(error.active.botId))
            is LiveCallMediaException -> CouldNotStart(error.message.orEmpty())
            is ApiException -> if (error.status == 0) Unreachable(error.message) else Refused(error.message)
            is java.io.IOException -> Unreachable(error.message ?: error.javaClass.simpleName)
            else -> CouldNotStart(error.message ?: error.javaClass.simpleName)
        }

        fun forEnd(call: LiveCallState): LiveCallNotice {
            val error = call.error?.takeIf { it.isNotEmpty() }
            if (call.endReason == "signed-out") return SignedOut(error)
            if (error != null) return EndedWithError(error, call.endReason in DROPPED_REASONS)
            return when (call.endReason) {
                "idle" -> EndedIdle
                "expired" -> EndedExpired
                "content" -> EndedContent
                "deleted" -> EndedDeleted
                "shutdown" -> EndedShutdown
                in DROPPED_REASONS -> Dropped
                else -> Ended
            }
        }
    }
}

/** What arrives on the `oai-events` data channel, reduced to what captions and the bar need. */
sealed interface LiveCallDataEvent {
    data object Started : LiveCallDataEvent
    data class InputTranscript(val delta: String) : LiveCallDataEvent
    data class OutputTranscript(val delta: String) : LiveCallDataEvent
    data class Closed(val reason: String?) : LiveCallDataEvent
    data class Error(val message: String) : LiveCallDataEvent
    data class Other(val type: String) : LiveCallDataEvent

    companion object {
        /** The one event the phone ever sends on the channel; the channel's allowlist refuses anything else. */
        const val CLOSE_COMMAND = """{"type":"session.close"}"""

        fun parse(text: String): LiveCallDataEvent? {
            val root = runCatching { WireJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
            fun field(obj: JsonObject?, key: String) = (obj?.get(key) as? JsonPrimitive)?.contentOrNull
            val type = field(root, "type") ?: return null
            return when (type) {
                "session.started" -> Started
                "session.input_transcript.delta" -> InputTranscript(field(root, "delta").orEmpty())
                "session.output_transcript.delta" -> OutputTranscript(field(root, "delta").orEmpty())
                "session.closed" -> Closed(field(root, "reason"))
                "error" -> Error(field(runCatching { root["error"]?.jsonObject }.getOrNull(), "message") ?: "unknown error")
                else -> Other(type)
            }
        }
    }
}

/**
 * The one caption line in the bar: the voice's words, or the person's own words while they speak. A change of speaker
 * starts a fresh line; a long line keeps its tail so the newest words are the ones on screen.
 */
data class LiveCaptions(val speaker: Speaker = Speaker.Voice, val line: String = "") {
    enum class Speaker { Voice, User }

    fun append(delta: String, from: Speaker): LiveCaptions {
        val base = if (from != speaker) "" else line
        return LiveCaptions(from, tail(base + delta))
    }

    companion object {
        const val MAX_CHARACTERS = 160

        /** Whitespace runs collapse to one space; a trailing space survives so the next delta does not glue on. */
        fun tail(text: String, limit: Int = MAX_CHARACTERS): String {
            var flat = text.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
            if (text.isNotEmpty() && text.last().isWhitespace() && flat.isNotEmpty()) flat += " "
            if (flat.length <= limit) return flat
            val cut = flat.takeLast(limit)
            val space = cut.indexOfFirst { it.isWhitespace() }
            return if (space < 0) cut else cut.substring(space + 1)
        }
    }
}

object LiveCallClock {
    /** "m:ss", or "h:mm:ss" once a call passes an hour. */
    fun text(seconds: Long): String {
        val total = seconds.coerceAtLeast(0)
        val hours = total / 3_600
        val minutes = (total % 3_600) / 60
        val rest = total % 60
        return if (hours > 0) "%d:%02d:%02d".format(hours, minutes, rest) else "%d:%02d".format(minutes, rest)
    }

    /** Seconds since a start the computer reported, never negative when its clock runs a little ahead. */
    fun elapsed(startedAtMs: Double, nowMs: Long = System.currentTimeMillis()): Long =
        ((nowMs - startedAtMs) / 1_000).toLong().coerceAtLeast(0)
}

/**
 * Where a call's sound goes. A headset the person has on or plugged in (wired, USB, Bluetooth, a car) always takes the
 * call, so the bot's answers are not played to the room while earbuds are in; the Speaker setting only chooses between
 * the loudspeaker and the earpiece when none is connected. The same rule as the iPhone's `LiveCallAudioRoute`.
 */
object LiveCallAudioRoute {
    enum class Output(val isHeadset: Boolean) {
        WiredHeadset(true), BluetoothHeadset(true), BluetoothLe(true), UsbHeadset(true), HearingAid(true), Car(true),
        Earpiece(false), Speaker(false), Other(false),
    }

    /** The output to use, from the ones connected, given the Speaker setting. */
    fun choose(speaker: Boolean, connected: List<Output>): Output =
        connected.firstOrNull { it.isHeadset } ?: if (speaker) Output.Speaker else Output.Earpiece
}

object LiveVoices {
    const val DEFAULT_VOICE = "marin"
    const val DEFAULT_IDLE_MINUTES = 5
}

internal fun liveCallFrame(root: JsonObject): Frame {
    val botId = root["botId"]!!.jsonPrimitive.content
    val threadId = root["threadId"]!!.jsonPrimitive.content
    // A call object this build cannot read is a broken frame, not the computer saying the line is free: only
    // `call: null` says that.
    val call = root["call"] ?: return Frame.Unknown("live.call")
    if (call is kotlinx.serialization.json.JsonNull) return Frame.LiveCall(botId, threadId, null)
    val state = runCatching { WireJson.decodeFromJsonElement(LiveCallState.serializer(), call) }.getOrNull()
        ?: return Frame.Unknown("live.call")
    return Frame.LiveCall(botId, threadId, state)
}
