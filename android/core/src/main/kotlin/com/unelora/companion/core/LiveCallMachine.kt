package com.unelora.companion.core

/**
 * A Live call as the phone sees it, with no microphone and no network: the phases the bar can be in, the events that
 * move it, and the effects the app must carry out. A straight port of the iPhone's `LiveCallMachine.swift`, so both
 * phones end, drop and retry a call by the same rules. The app's LiveCallController owns the WebRTC media and the
 * HTTP calls and feeds this machine; the machine decides.
 *
 * The computer owns the call. The phone's phase is only ever what it is doing about it: starting one, being on it,
 * ending it, or showing why it stopped. Frames about calls this phone did not start never move the machine.
 */
class LiveCallMachine {
    data class Target(val botId: String, val botName: String, val threadId: String)

    sealed interface Phase {
        data object Idle : Phase
        /** Mic permission, offer, POST: all in flight. */
        data class Starting(val target: Target) : Phase
        /** The computer accepted; [call] is its latest word on the call. */
        data class Live(val target: Target, val call: LiveCallState) : Phase
        /** We asked the computer to end it; waiting for its word or a timeout. */
        data class Ending(val target: Target, val call: LiveCallState) : Phase
        /** Over, and the bar says why until the person dismisses it. */
        data class Stopped(val target: Target, val notice: LiveCallNotice) : Phase
    }

    sealed interface Event {
        data class Start(val target: Target) : Event
        data object MicDenied : Event
        data class Started(val call: LiveCallState) : Event
        data class StartFailed(val notice: LiveCallNotice) : Event
        /** The computer's current call: a `live.call` frame or `GET /api/live/call`. */
        data class ServerCall(val call: LiveCallState?) : Event
        data object MediaFailed : Event
        data object MediaConnected : Event
        data object ChannelOpened : Event
        data class ConnectTimedOut(val callId: String) : Event
        data object ChannelClosed : Event
        data object HangUp : Event
        data object LeaveForeground : Event
        /** Audio focus was lost to a phone call or another app that needs the microphone. */
        data object Interrupted : Event
        data object SignedOut : Event
        data object Ended : Event
        data object EndTimedOut : Event
        data object Retry : Event
        data object Dismiss : Event
        data class StartAbandoned(val callId: String) : Event
    }

    sealed interface Effect {
        data class Begin(val target: Target) : Effect
        data object AbortStart : Effect
        data class CloseMedia(val sendClose: Boolean) : Effect
        data class EndOnServer(val callId: String) : Effect
        data object AwaitEnd : Effect
        data class AwaitMedia(val callId: String) : Effect
        data object StartClock : Effect
    }

    var phase: Phase = Phase.Idle
        private set(value) {
            field = value
            if (value !is Phase.Stopped) stoppedCallId = null
        }

    /** The call a Stopped phase came from, so the computer's later `ended` frame can still say why. */
    private var stoppedCallId: String? = null
    private var mediaConnected = false
    private var channelOpen = false
    private var clockStarted = false

    /** The last call the computer made for this phone, kept after idle so its own late frames never read as remote. */
    var lastCallId: String? = null
        private set

    val isIdle: Boolean get() = phase is Phase.Idle
    val isActive: Boolean get() = phase is Phase.Starting || phase is Phase.Live || phase is Phase.Ending

    val target: Target?
        get() = when (val p = phase) {
            Phase.Idle -> null
            is Phase.Starting -> p.target
            is Phase.Live -> p.target
            is Phase.Ending -> p.target
            is Phase.Stopped -> p.target
        }

    /** The bar says "Conectando…" until the computer reports the call attached and the data channel is open. */
    val isConnecting: Boolean
        get() = (phase as? Phase.Live)?.let { it.call.status == LiveCallStatus.Connecting || !channelOpen } ?: false

    val call: LiveCallState?
        get() = when (val p = phase) {
            is Phase.Live -> p.call
            is Phase.Ending -> p.call
            else -> null
        }

    fun concerns(threadId: String): Boolean = !isIdle && target?.threadId == threadId
    fun allowsStart(threadId: String): Boolean = !isActive && !concerns(threadId)

    /** A call the computer runs on this chat that another device holds; never this phone's own. */
    fun remoteCall(line: LiveCallState?, threadId: String): LiveCallState? =
        line?.takeIf { it.isRunning && it.status != LiveCallStatus.Ending && it.threadId == threadId && it.callId != lastCallId }

    fun handle(event: Event): List<Effect> {
        val p = phase
        return when {
            // starting
            event is Event.Start && (p is Phase.Idle || p is Phase.Stopped) -> beginCall(event.target)
            event is Event.Retry && p is Phase.Stopped && p.notice.canRetry -> beginCall(p.target)
            p is Phase.Starting && event is Event.MicDenied -> {
                phase = Phase.Stopped(p.target, LiveCallNotice.MicDenied)
                listOf(Effect.CloseMedia(sendClose = false))
            }
            p is Phase.Starting && event is Event.Started -> {
                lastCallId = event.call.callId
                if (event.call.status == LiveCallStatus.Ended) {
                    stop(p.target, LiveCallNotice.forEnd(event.call), event.call.callId)
                    listOf(Effect.CloseMedia(sendClose = false))
                } else {
                    phase = Phase.Live(p.target, event.call)
                    (if (mediaConnected) emptyList() else listOf(Effect.AwaitMedia(event.call.callId))) + goLive()
                }
            }
            (p is Phase.Starting || p is Phase.Live) && event is Event.MediaConnected -> {
                mediaConnected = true
                emptyList()
            }
            (p is Phase.Starting || p is Phase.Live) && event is Event.ChannelOpened -> {
                mediaConnected = true
                channelOpen = true
                goLive()
            }
            p is Phase.Starting && event is Event.ChannelClosed -> {
                channelOpen = false
                emptyList()
            }
            p is Phase.Starting && event is Event.StartFailed -> {
                phase = Phase.Stopped(p.target, event.notice)
                listOf(Effect.CloseMedia(sendClose = false))
            }
            p is Phase.Starting && (event is Event.LeaveForeground || event is Event.Interrupted || event is Event.HangUp) -> {
                phase = Phase.Idle
                listOf(Effect.AbortStart, Effect.CloseMedia(sendClose = true))
            }
            p is Phase.Starting && event is Event.SignedOut -> {
                phase = Phase.Stopped(p.target, LiveCallNotice.SignedOut(null))
                listOf(Effect.AbortStart, Effect.CloseMedia(sendClose = true))
            }

            // live
            p is Phase.Live && event is Event.ServerCall -> {
                val latest = event.call
                when {
                    latest == null -> {
                        stop(p.target, LiveCallNotice.Ended, p.call.callId)
                        listOf(Effect.CloseMedia(sendClose = true))
                    }
                    latest.callId != p.call.callId -> emptyList()
                    latest.status == LiveCallStatus.Ended -> {
                        stop(p.target, LiveCallNotice.forEnd(latest), p.call.callId)
                        listOf(Effect.CloseMedia(sendClose = true))
                    }
                    else -> {
                        phase = Phase.Live(p.target, latest)
                        goLive()
                    }
                }
            }
            p is Phase.Live && (event is Event.HangUp || event is Event.LeaveForeground || event is Event.Interrupted) -> {
                phase = Phase.Ending(p.target, p.call)
                listOf(Effect.CloseMedia(sendClose = true), Effect.EndOnServer(p.call.callId), Effect.AwaitEnd)
            }
            p is Phase.Live && event is Event.MediaFailed -> {
                stop(p.target, LiveCallNotice.Dropped, p.call.callId)
                listOf(Effect.CloseMedia(sendClose = false), Effect.EndOnServer(p.call.callId))
            }
            p is Phase.Live && event is Event.SignedOut -> {
                // At once, on the phone's own side: `session.close` on the channel ends the voice session even when
                // the computer no longer takes this phone's requests.
                stop(p.target, LiveCallNotice.SignedOut(null), p.call.callId)
                listOf(Effect.CloseMedia(sendClose = true), Effect.EndOnServer(p.call.callId))
            }
            p is Phase.Live && event is Event.ConnectTimedOut && event.callId == p.call.callId && !mediaConnected -> {
                stop(p.target, LiveCallNotice.AudioNeverConnected, p.call.callId)
                listOf(Effect.CloseMedia(sendClose = true), Effect.EndOnServer(p.call.callId))
            }
            p is Phase.Live && event is Event.ChannelClosed -> {
                stop(p.target, LiveCallNotice.Ended, p.call.callId)
                listOf(Effect.CloseMedia(sendClose = false), Effect.EndOnServer(p.call.callId))
            }

            // ending
            p is Phase.Ending && (event is Event.Ended || event is Event.EndTimedOut) -> {
                phase = Phase.Idle
                emptyList()
            }
            p is Phase.Ending && event is Event.ServerCall -> {
                val latest = event.call
                if (latest == null || (latest.callId == p.call.callId && latest.status == LiveCallStatus.Ended)) phase = Phase.Idle
                emptyList()
            }

            // stopped
            p is Phase.Stopped && p.notice == LiveCallNotice.Ended && event is Event.ServerCall &&
                event.call != null && event.call.callId == stoppedCallId && event.call.status == LiveCallStatus.Ended -> {
                // The computer's word on why, after the data channel already stopped it. Only a plain "ended" is
                // replaced: a drop the phone saw itself stays a drop.
                phase = Phase.Stopped(p.target, LiveCallNotice.forEnd(event.call))
                stoppedCallId = event.call.callId
                emptyList()
            }
            p is Phase.Stopped && p.notice == LiveCallNotice.Ended && event is Event.SignedOut && stoppedCallId != null -> {
                val id = stoppedCallId
                phase = Phase.Stopped(p.target, LiveCallNotice.SignedOut(null))
                stoppedCallId = id
                emptyList()
            }
            p is Phase.Stopped && event is Event.Dismiss -> {
                phase = Phase.Idle
                emptyList()
            }

            // any phase
            event is Event.StartAbandoned -> {
                if (call == null) lastCallId = event.callId
                emptyList()
            }
            else -> emptyList()
        }
    }

    private fun beginCall(target: Target): List<Effect> {
        phase = Phase.Starting(target)
        mediaConnected = false
        channelOpen = false
        clockStarted = false
        return listOf(Effect.Begin(target))
    }

    private fun goLive(): List<Effect> {
        if (phase !is Phase.Live || isConnecting || clockStarted) return emptyList()
        clockStarted = true
        return listOf(Effect.StartClock)
    }

    private fun stop(target: Target, notice: LiveCallNotice, callId: String) {
        phase = Phase.Stopped(target, notice)
        stoppedCallId = callId
    }

    companion object {
        /** How long a call's audio has to get through once the answer is in, before the phone drops the call. */
        const val CONNECT_TIMEOUT_MS = 20_000L
    }
}
