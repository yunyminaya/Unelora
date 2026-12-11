package com.unelora.companion.core

import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StoreTest {
    private val hydrated = CompanionState().hydrated(Fleet.decode(fixture("updates-fleet")))

    @Test fun updatesComeInCareOrderAndSkipQuietOrHiddenChats() {
        val updates = hydrated.updates()
        assertEquals(listOf("t-ask-new", "t-ask-old"), updates.needsYou.map { it.chat.threadId })
        assertEquals(listOf("t-busy", "r-busy"), updates.working.map { it.threadId })
        assertEquals(listOf("t-review", "r-unread"), updates.toReview.map { it.threadId })
    }

    @Test fun eachChatShowsOnlyItsNewestAsk() {
        val needsYou = hydrated.updates().needsYou
        assertEquals("All gates are green on the fork", needsYou[0].question)
        assertEquals("req-old-second", needsYou[1].requestId)
    }

    @Test fun framesFoldIntoTheTranscriptAndAdvanceTheCursor() {
        val frames = (WireJson.parseToJsonElement(fixture("sse-frames")) as JsonArray).map { Frames.decode(it.toString())!! }
        val state = frames.fold(CompanionState()) { acc, frame -> acc.apply(frame) }
        val thread = "58c85a55-425d-4180-944f-d03f38f9bbbf"
        assertEquals(6, state.messages(thread).size)
        assertEquals("f5696cc9:${frames.last { it.seq != null }.seq}", state.cursor)
        assertEquals(1, state.bots.size)
    }

    @Test fun aRepeatedMessageReplacesRatherThanDuplicates() {
        val message = Message(id = "m", text = "draft")
        val state = CompanionState().apply(Frame.MessageAdded("t", message)).apply(Frame.MessagePatched("t", message.copy(text = "final")))
        assertEquals(listOf("final"), state.messages("t").map { it.text })
    }

    @Test fun streamingTextGrowsUntilTheReplyLands() {
        var state = CompanionState()
        state = state.apply(Frame.Runtime(RuntimeEvent("content.delta", "t", "Hel", "assistant_text")))
        state = state.apply(Frame.Runtime(RuntimeEvent("content.delta", "t", "lo", "assistant_text")))
        state = state.apply(Frame.Runtime(RuntimeEvent("content.delta", "t", "thinking", "reasoning_text")))
        assertEquals("Hello", state.streaming["t"])
        state = state.apply(Frame.MessageAdded("t", Message(id = "r", role = "bot", text = "Hello")))
        assertNull(state.streaming["t"])
    }

    @Test fun anOlderPageGoesAboveWhatIsHeld() {
        val state = CompanionState().apply(Frame.MessageAdded("t", Message(id = "new", at = 2.0)))
            .withPage("t", ThreadPage(listOf(Message(id = "old", at = 1.0)), hasMore = false), older = true)
        assertEquals(listOf("old", "new"), state.messages("t").map { it.id })
        assertTrue(state.hasMore["t"] == false)
    }

    @Test fun theWatchSnapshotCarriesNoTranscriptAndOnlyTappableAsks() {
        val snapshot = WatchSnapshot.of(hydrated, paired = true)
        assertEquals(listOf("req-new", "req-old-second"), snapshot.asks.map { it.id })
        assertEquals(listOf("Ship it", "Hold"), snapshot.asks[0].options)
        assertTrue(snapshot.agents.none { it.id == "bot-hidden" })
        assertEquals(true, snapshot.agents.first { it.id == "bot-busy" }.working)
        val decoded = WatchWire.snapshot(WatchWire.encode(snapshot))
        assertEquals(snapshot, decoded)
    }
}
