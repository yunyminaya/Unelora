package com.unelora.companion.core

import com.unelora.companion.core.LiveCallAudioRoute.Output
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveCallSupportTest {
    private fun call(endReason: String?, error: String? = null) =
        LiveCallState("c1", "b1", "t1", "desktop", "marin", 1.0, LiveCallStatus.Ended, endReason, error)

    @Test fun startFailuresAreClassified() {
        assertEquals(LiveCallNotice.NeedsKey, LiveCallNotice.forStartFailure(LiveCallStartException.NeedsKey("x")) { null })
        assertFalse(LiveCallNotice.NeedsKey.canRetry)
        val busy = LiveCallNotice.forStartFailure(LiveCallStartException.Busy(call(null).copy(status = LiveCallStatus.Live), "x")) { if (it == "b1") "Ada" else null }
        assertEquals(LiveCallNotice.Busy("desktop", "Ada"), busy)
        assertFalse(busy.canRetry)
        assertEquals(LiveCallNotice.Refused("No hay saldo."), LiveCallNotice.forStartFailure(ApiException(502, "No hay saldo.")) { null })
        assertEquals(LiveCallNotice.Unreachable("timeout"), LiveCallNotice.forStartFailure(java.net.SocketTimeoutException("timeout")) { null })
        assertEquals(LiveCallNotice.CouldNotStart("bad sdp"), LiveCallNotice.forStartFailure(LiveCallMediaException.AnswerRejected("bad sdp")) { null })
        assertTrue(LiveCallNotice.Refused("x").canRetry)
        assertTrue(LiveCallNotice.Unreachable("x").canRetry)
        assertFalse(LiveCallNotice.MicDenied.canRetry)
    }

    @Test fun anEndedCallIsExplainedByItsReason() {
        assertEquals(LiveCallNotice.Ended, LiveCallNotice.forEnd(call("hung-up")))
        assertEquals(LiveCallNotice.Ended, LiveCallNotice.forEnd(call(null)))
        assertEquals(LiveCallNotice.EndedIdle, LiveCallNotice.forEnd(call("idle")))
        assertEquals(LiveCallNotice.EndedExpired, LiveCallNotice.forEnd(call("expired")))
        assertEquals(LiveCallNotice.EndedContent, LiveCallNotice.forEnd(call("content")))
        assertEquals(LiveCallNotice.EndedDeleted, LiveCallNotice.forEnd(call("deleted")))
        assertEquals(LiveCallNotice.EndedShutdown, LiveCallNotice.forEnd(call("shutdown")))
        assertEquals(LiveCallNotice.Ended, LiveCallNotice.forEnd(call("a-reason-from-a-newer-computer")))
        for (reason in listOf("sideband-lost", "connection-lost", "remote-hangup")) {
            assertEquals(LiveCallNotice.Dropped, LiveCallNotice.forEnd(call(reason)))
            assertTrue(LiveCallNotice.forEnd(call(reason, "w")).canRetry)
        }
        assertEquals(LiveCallNotice.EndedWithError("w", true), LiveCallNotice.forEnd(call("error", "w")))
        assertEquals(LiveCallNotice.EndedWithError("w", false), LiveCallNotice.forEnd(call("shutdown", "w")))
        assertEquals(LiveCallNotice.SignedOut("w"), LiveCallNotice.forEnd(call("signed-out", "w")))
        assertFalse(LiveCallNotice.SignedOut("w").canRetry)
        for (reason in listOf("hung-up", "idle", "expired", "content", "deleted", "shutdown")) assertFalse(reason, LiveCallNotice.forEnd(call(reason, "w")).canRetry)
    }

    @Test fun parsesTheEventsCaptionsNeedAndNothingMore() {
        assertEquals(LiveCallDataEvent.Started, LiveCallDataEvent.parse("""{"type":"session.started","session":{"id":"s"}}"""))
        assertEquals(LiveCallDataEvent.InputTranscript("hola"), LiveCallDataEvent.parse("""{"type":"session.input_transcript.delta","delta":"hola","start_ms":1}"""))
        assertEquals(LiveCallDataEvent.OutputTranscript(" ahí"), LiveCallDataEvent.parse("""{"type":"session.output_transcript.delta","delta":" ahí"}"""))
        assertEquals(LiveCallDataEvent.Closed("close_requested"), LiveCallDataEvent.parse("""{"type":"session.closed","reason":"close_requested","usage":{"seconds":4}}"""))
        assertEquals(LiveCallDataEvent.Error("append pending"), LiveCallDataEvent.parse("""{"type":"error","error":{"code":"x","message":"append pending"}}"""))
        assertEquals(LiveCallDataEvent.Other("info"), LiveCallDataEvent.parse("""{"type":"info"}"""))
        assertNull(LiveCallDataEvent.parse("not json"))
        assertNull(LiveCallDataEvent.parse("""{"delta":"no type"}"""))
        assertEquals("""{"type":"session.close"}""", LiveCallDataEvent.CLOSE_COMMAND)
    }

    @Test fun captionsKeepOneLinePerSpeakerAndTheTail() {
        var c = LiveCaptions().append("Hola", LiveCaptions.Speaker.Voice).append(" ahí.", LiveCaptions.Speaker.Voice)
        assertEquals("Hola ahí.", c.line)
        c = c.append("Qué tengo", LiveCaptions.Speaker.User)
        assertEquals("Qué tengo", c.line)
        assertEquals(LiveCaptions.Speaker.User, c.speaker)
        c = c.append("Dos cosas", LiveCaptions.Speaker.Voice)
        assertEquals("Dos cosas", c.line)
        var long = LiveCaptions()
        for (i in 1..80) long = long.append("word$i ", LiveCaptions.Speaker.Voice)
        assertTrue(long.line.length <= LiveCaptions.MAX_CHARACTERS)
        assertTrue(long.line.trimEnd().endsWith("word80"))
        assertTrue(long.line.startsWith("word"))
        assertEquals("one two three four", LiveCaptions().append("one\n two   three\tfour", LiveCaptions.Speaker.Voice).line)
    }

    @Test fun theClockReadsLikeThePhoneApp() {
        assertEquals("0:00", LiveCallClock.text(0))
        assertEquals("0:07", LiveCallClock.text(7))
        assertEquals("1:05", LiveCallClock.text(65))
        assertEquals("1:01:01", LiveCallClock.text(3_661))
        assertEquals("0:00", LiveCallClock.text(-5))
        assertEquals(90L, LiveCallClock.elapsed(1_700_000_000_000.0, 1_700_000_090_000))
        assertEquals(0L, LiveCallClock.elapsed(1_700_000_500_000.0, 1_700_000_090_000))
    }

    @Test fun aHeadsetAlwaysTakesTheCall() {
        for (headset in Output.entries.filter { it.isHeadset }) {
            assertEquals(headset, LiveCallAudioRoute.choose(true, listOf(Output.Speaker, headset)))
            assertEquals(headset, LiveCallAudioRoute.choose(false, listOf(headset)))
        }
        assertEquals(Output.Speaker, LiveCallAudioRoute.choose(true, listOf(Output.Earpiece, Output.Speaker)))
        assertEquals(Output.Earpiece, LiveCallAudioRoute.choose(false, listOf(Output.Earpiece, Output.Speaker)))
        assertEquals(Output.Speaker, LiveCallAudioRoute.choose(true, emptyList()))
    }

    @Test fun theLiveCallFrameSaysWhenTheLineIsFree() {
        val busy = Frames.decode("""{"kind":"live.call","botId":"b1","threadId":"t1","call":{"callId":"c1","botId":"b1","threadId":"t1","client":"desktop","voice":"marin","startedAt":1,"status":"live"}}""")!!.frame
        assertEquals(LiveCallStatus.Live, (busy as Frame.LiveCall).call?.status)
        val free = Frames.decode("""{"kind":"live.call","botId":"b1","threadId":"t1","call":null}""")!!.frame
        assertEquals(Frame.LiveCall("b1", "t1", null), free)
        val newer = Frames.decode("""{"kind":"live.call","botId":"b1","threadId":"t1","call":{"callId":"c1","botId":"b1","threadId":"t1","status":"ringing-in-2027"}}""")!!.frame
        assertEquals(LiveCallStatus.Unknown, (newer as Frame.LiveCall).call?.status)
        assertTrue(newer.call!!.isRunning)
        assertEquals(Frame.Unknown("live.call"), Frames.decode("""{"kind":"live.call","botId":"b1","threadId":"t1","call":{"oops":1}}""")!!.frame)
        assertEquals(Frame.Unknown("live.call"), Frames.decode("""{"kind":"live.call","botId":"b1","threadId":"t1"}""")!!.frame)

        val state = CompanionState().apply(busy)
        assertEquals("c1", state.liveCall?.callId)
        assertNull(state.apply(free).liveCall)
    }
}
