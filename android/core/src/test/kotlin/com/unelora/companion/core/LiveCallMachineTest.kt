package com.unelora.companion.core

import com.unelora.companion.core.LiveCallMachine.Effect
import com.unelora.companion.core.LiveCallMachine.Event
import com.unelora.companion.core.LiveCallMachine.Phase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// Every way a Live call can go, as transitions, ported case for case from the iPhone's LiveCallMachineTests.swift.
class LiveCallMachineTest {
    private val ada = LiveCallMachine.Target("b1", "Ada", "t1")

    private fun call(status: LiveCallStatus = LiveCallStatus.Connecting, id: String = "c1", endReason: String? = null, error: String? = null) =
        LiveCallState(callId = id, botId = "b1", threadId = "t1", client = "android", voice = "marin", startedAt = 1.0, status = status, endReason = endReason, error = error)

    private fun live() = LiveCallMachine().apply { handle(Event.Start(ada)); handle(Event.Started(call())) }

    @Test fun startBeginsMediaAndTheRequest() {
        val m = LiveCallMachine()
        assertTrue(m.isIdle)
        assertEquals(listOf(Effect.Begin(ada)), m.handle(Event.Start(ada)))
        assertEquals(Phase.Starting(ada), m.phase)
        assertTrue(m.isActive)
        assertTrue(m.concerns("t1"))
        assertFalse(m.concerns("t2"))
        assertEquals(emptyList<Effect>(), m.handle(Event.Start(ada)))
    }

    @Test fun theComputersAcceptanceMakesTheCallLive() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(listOf(Effect.AwaitMedia("c1")), m.handle(Event.Started(call())))
        assertEquals(Phase.Live(ada, call()), m.phase)
    }

    @Test fun anAcceptanceThatAlreadyEndedStopsWithTheComputersReason() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(listOf(Effect.CloseMedia(false)), m.handle(Event.Started(call(LiveCallStatus.Ended, endReason = "sideband-lost"))))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Dropped), m.phase)
        assertEquals("c1", m.lastCallId)
        assertFalse(m.isActive)
    }

    @Test fun aDeniedMicrophoneStopsWithoutARetry() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(listOf(Effect.CloseMedia(false)), m.handle(Event.MicDenied))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.MicDenied), m.phase)
        assertEquals(emptyList<Effect>(), m.handle(Event.Retry))
    }

    @Test fun aFailedStartShowsWhyAndCanBeRetried() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(listOf(Effect.CloseMedia(false)), m.handle(Event.StartFailed(LiveCallNotice.Refused("no"))))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Refused("no")), m.phase)
        assertEquals(listOf(Effect.Begin(ada)), m.handle(Event.Retry))
        assertEquals(Phase.Starting(ada), m.phase)
    }

    @Test fun leavingOrHangingUpWhileStartingAbortsQuietly() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(listOf(Effect.AbortStart, Effect.CloseMedia(true)), m.handle(Event.LeaveForeground))
        assertTrue(m.isIdle)
        val h = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(listOf(Effect.AbortStart, Effect.CloseMedia(true)), h.handle(Event.HangUp))
        assertEquals(emptyList<Effect>(), h.handle(Event.Started(call())))
        assertTrue(h.isIdle)
        assertTrue(h.allowsStart("t1"))
    }

    @Test fun anAbandonedStartsCallIsStillKnownAsThisPhones() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)); handle(Event.HangUp) }
        m.handle(Event.StartAbandoned("c9"))
        assertEquals("c9", m.lastCallId)
        assertNull(m.remoteCall(call(id = "c9"), "t1"))
        val running = live()
        running.handle(Event.StartAbandoned("old"))
        assertEquals("c1", running.lastCallId)
    }

    @Test fun theClockStartsOnceTheComputerAndTheChannelAreBothThere() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)) }
        m.handle(Event.Started(call()))
        assertTrue(m.isConnecting)
        assertEquals(emptyList<Effect>(), m.handle(Event.ChannelOpened))
        assertTrue(m.isConnecting)
        assertEquals(listOf(Effect.StartClock), m.handle(Event.ServerCall(call(LiveCallStatus.Live))))
        assertFalse(m.isConnecting)
        assertEquals(emptyList<Effect>(), m.handle(Event.ServerCall(call(LiveCallStatus.Live))))

        val computerFirst = live()
        assertEquals(emptyList<Effect>(), computerFirst.handle(Event.ServerCall(call(LiveCallStatus.Live))))
        assertTrue(computerFirst.isConnecting)
        assertEquals(listOf(Effect.StartClock), computerFirst.handle(Event.ChannelOpened))
    }

    @Test fun aChannelThatOpenedBeforeTheAnswerCounts() {
        val m = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(emptyList<Effect>(), m.handle(Event.ChannelOpened))
        assertEquals(listOf(Effect.StartClock), m.handle(Event.Started(call(LiveCallStatus.Live))))
    }

    @Test fun eachCallGetsItsOwnClock() {
        val m = live()
        m.handle(Event.ChannelOpened)
        assertEquals(listOf(Effect.StartClock), m.handle(Event.ServerCall(call(LiveCallStatus.Live))))
        m.handle(Event.HangUp); m.handle(Event.Ended); m.handle(Event.Start(ada))
        m.handle(Event.Started(call(id = "c2")))
        assertTrue(m.isConnecting)
        assertEquals(emptyList<Effect>(), m.handle(Event.ServerCall(call(LiveCallStatus.Live, id = "c2"))))
        assertEquals(listOf(Effect.StartClock), m.handle(Event.ChannelOpened))
    }

    @Test fun endedFramesStopOnlyThisCall() {
        val m = live()
        assertEquals(emptyList<Effect>(), m.handle(Event.ServerCall(call(LiveCallStatus.Ended, id = "old"))))
        assertEquals(Phase.Live(ada, call()), m.phase)
        assertEquals(listOf(Effect.CloseMedia(true)), m.handle(Event.ServerCall(call(LiveCallStatus.Ended, endReason = "idle"))))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.EndedIdle), m.phase)
    }

    @Test fun nullFromTheComputerEndsTheCallOnce() {
        val m = live()
        assertEquals(listOf(Effect.CloseMedia(true)), m.handle(Event.ServerCall(null)))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Ended), m.phase)
        assertEquals(emptyList<Effect>(), m.handle(Event.ServerCall(null)))
    }

    @Test fun hangingUpTellsTheComputerAndLeavesNoNotice() {
        for (event in listOf(Event.HangUp, Event.LeaveForeground, Event.Interrupted)) {
            val m = live()
            assertEquals(listOf(Effect.CloseMedia(true), Effect.EndOnServer("c1"), Effect.AwaitEnd), m.handle(event))
            assertTrue(m.isActive)
            m.handle(Event.ServerCall(call(LiveCallStatus.Ended, endReason = "hung-up")))
            assertTrue(m.isIdle)
            assertEquals(emptyList<Effect>(), m.handle(Event.HangUp))
        }
        val t = live().apply { handle(Event.HangUp) }
        t.handle(Event.EndTimedOut)
        assertTrue(t.isIdle)
    }

    @Test fun mediaFailureIsADropTheComputerHearsAbout() {
        val m = live()
        assertEquals(listOf(Effect.CloseMedia(false), Effect.EndOnServer("c1")), m.handle(Event.MediaFailed))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Dropped), m.phase)
        m.handle(Event.Ended)
        m.handle(Event.ServerCall(call(LiveCallStatus.Ended, endReason = "hung-up")))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Dropped), m.phase)
    }

    @Test fun theComputersReasonStillArrivesAfterTheChannelCloses() {
        val m = live()
        assertEquals(listOf(Effect.CloseMedia(false), Effect.EndOnServer("c1")), m.handle(Event.ChannelClosed))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Ended), m.phase)
        m.handle(Event.ServerCall(call(LiveCallStatus.Ended, id = "old", endReason = "idle")))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Ended), m.phase)
        assertEquals(emptyList<Effect>(), m.handle(Event.ServerCall(call(LiveCallStatus.Ended, endReason = "error", error = "OpenAI cayó."))))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.EndedWithError("OpenAI cayó.", true)), m.phase)

        val d = live().apply { handle(Event.ChannelClosed); handle(Event.Dismiss) }
        d.handle(Event.ServerCall(call(LiveCallStatus.Ended, endReason = "idle")))
        assertTrue(d.isIdle)
    }

    @Test fun audioThatNeverConnectsIsDroppedAfterTwentySeconds() {
        val line = Timeline()
        line.send(Event.Start(ada)); line.send(Event.Started(call()))
        line.advance(19_000)
        assertEquals(Phase.Live(ada, call()), line.machine.phase)
        line.advance(1_000)
        assertEquals(Phase.Stopped(ada, LiveCallNotice.AudioNeverConnected), line.machine.phase)
        assertEquals(listOf("c1"), line.endRequests)
        line.send(Event.Ended); line.send(Event.ServerCall(call(LiveCallStatus.Ended, endReason = "hung-up")))
        line.advance(60_000)
        assertEquals(Phase.Stopped(ada, LiveCallNotice.AudioNeverConnected), line.machine.phase)
        assertEquals(listOf("c1"), line.endRequests)
        assertTrue(LiveCallNotice.AudioNeverConnected.canRetry)
    }

    @Test fun audioThatConnectsInTimeIsNeverDropped() {
        val line = Timeline()
        line.send(Event.Start(ada)); line.send(Event.Started(call()))
        line.advance(3_000); line.send(Event.MediaConnected); line.advance(120_000)
        assertEquals(Phase.Live(ada, call()), line.machine.phase)
        val early = Timeline()
        early.send(Event.Start(ada)); early.send(Event.MediaConnected); early.send(Event.Started(call()))
        assertTrue(early.alarms.isEmpty())
    }

    @Test fun aLaterCallIsNotDroppedByAnEarlierCallsTimeout() {
        val line = Timeline()
        line.send(Event.Start(ada)); line.send(Event.Started(call()))
        line.advance(2_000); line.send(Event.HangUp); line.send(Event.Ended)
        line.advance(8_000); line.send(Event.Start(ada)); line.send(Event.Started(call(id = "c2")))
        line.advance(10_000)
        assertEquals(Phase.Live(ada, call(id = "c2")), line.machine.phase)
        line.advance(10_000)
        assertEquals(Phase.Stopped(ada, LiveCallNotice.AudioNeverConnected), line.machine.phase)
        assertEquals(listOf("c1", "c2"), line.endRequests)
        line.send(Event.Retry); line.send(Event.Started(call(id = "c3"))); line.send(Event.MediaConnected)
        line.advance(120_000)
        assertEquals(Phase.Live(ada, call(id = "c3")), line.machine.phase)
    }

    @Test fun signingOutHangsUpAtOnceWithoutTryAgain() {
        val m = live()
        assertEquals(listOf(Effect.CloseMedia(true), Effect.EndOnServer("c1")), m.handle(Event.SignedOut))
        assertEquals(Phase.Stopped(ada, LiveCallNotice.SignedOut(null)), m.phase)
        assertEquals(emptyList<Effect>(), m.handle(Event.Retry))

        val s = LiveCallMachine().apply { handle(Event.Start(ada)) }
        assertEquals(listOf(Effect.AbortStart, Effect.CloseMedia(true)), s.handle(Event.SignedOut))
        assertEquals(emptyList<Effect>(), s.handle(Event.Started(call())))

        val closed = live().apply { handle(Event.ChannelClosed); handle(Event.SignedOut) }
        assertEquals(Phase.Stopped(ada, LiveCallNotice.SignedOut(null)), closed.phase)
        val dropped = live().apply { handle(Event.MediaFailed); handle(Event.SignedOut) }
        assertEquals(Phase.Stopped(ada, LiveCallNotice.Dropped), dropped.phase)
        val failed = LiveCallMachine().apply { handle(Event.Start(ada)); handle(Event.StartFailed(LiveCallNotice.NeedsKey)); handle(Event.SignedOut) }
        assertEquals(Phase.Stopped(ada, LiveCallNotice.NeedsKey), failed.phase)
    }

    @Test fun onlyOneCallAtATimeAndAStoppedCallHoldsOnlyItsChat() {
        val m = LiveCallMachine()
        m.handle(Event.Start(ada))
        assertFalse(m.allowsStart("t2"))
        m.handle(Event.Started(call()))
        assertFalse(m.allowsStart("t2"))
        m.handle(Event.ServerCall(call(LiveCallStatus.Ended, endReason = "idle")))
        assertFalse(m.allowsStart("t1"))
        assertTrue(m.allowsStart("t2"))
        val bo = LiveCallMachine.Target("b2", "Bo", "t2")
        assertEquals(listOf(Effect.Begin(bo)), m.handle(Event.Start(bo)))
        assertFalse(m.concerns("t1"))
    }

    @Test fun theRemoteBarShowsOnlyAnotherDevicesRunningCallOnItsChat() {
        val m = live().apply { handle(Event.HangUp); handle(Event.EndTimedOut) }
        assertNull(m.remoteCall(call(LiveCallStatus.Live), "t1"))
        val idle = LiveCallMachine()
        val desktop = call(LiveCallStatus.Live, id = "desk").copy(client = "desktop")
        assertEquals(desktop, idle.remoteCall(desktop, "t1"))
        assertNull(idle.remoteCall(desktop, "t2"))
        assertNull(idle.remoteCall(desktop.copy(status = LiveCallStatus.Ending), "t1"))
        assertEquals(desktop.copy(status = LiveCallStatus.Unknown), idle.remoteCall(desktop.copy(status = LiveCallStatus.Unknown), "t1"))
        assertEquals(emptyList<Effect>(), idle.handle(Event.ServerCall(desktop)))
        assertTrue(idle.isIdle)
    }

    private class Timeline {
        val machine = LiveCallMachine()
        var now = 0L
        val alarms = mutableListOf<Pair<Long, Event>>()
        val endRequests = mutableListOf<String>()

        fun send(event: Event) {
            for (effect in machine.handle(event)) when (effect) {
                is Effect.AwaitMedia -> alarms += (now + LiveCallMachine.CONNECT_TIMEOUT_MS) to Event.ConnectTimedOut(effect.callId)
                is Effect.EndOnServer -> endRequests += effect.callId
                else -> {}
            }
        }

        fun advance(ms: Long) {
            now += ms
            while (true) {
                val due = alarms.filter { it.first <= now }.minByOrNull { it.first } ?: break
                alarms.remove(due)
                send(due.second)
            }
        }
    }
}
