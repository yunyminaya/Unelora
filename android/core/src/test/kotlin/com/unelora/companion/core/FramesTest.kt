package com.unelora.companion.core

import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FramesTest {
    private val captured: List<StreamFrame> =
        (WireJson.parseToJsonElement(fixture("sse-frames")) as JsonArray).map { requireNotNull(Frames.decode(it.toString())) }

    @Test fun decodesEveryCapturedFrame() {
        assertEquals(listOf("Hello", "MessageAdded", "MessageAdded", "MessageAdded", "MessageAdded", "MessageAdded", "MessageAdded", "BotChanged"),
            captured.map { it.frame::class.simpleName })
        val hello = captured.first().frame as Frame.Hello
        assertEquals("f5696cc9:3", hello.cursor)
        assertEquals(false, hello.resumed)
        assertEquals(4, captured[1].seq)
    }

    @Test fun anUnknownKindIsKeptAsUnknown() {
        val frame = Frames.decode("""{"kind":"routine.next","seq":9,"routine":{}}""")!!
        assertEquals(Frame.Unknown("routine.next"), frame.frame)
        assertEquals(9, frame.seq)
    }

    @Test fun aMalformedKnownFrameDoesNotThrow() {
        assertTrue(Frames.decode("""{"kind":"message","threadId":"t"}""")!!.frame is Frame.Unknown)
    }

    @Test fun anUnknownMessageKindStillDecodes() {
        val frame = Frames.decode("""{"kind":"message","threadId":"t","message":{"id":"m","role":"robot","kind":"hologram","at":1,"text":"hi"}}""")!!.frame
        val message = (frame as Frame.MessageAdded).message
        assertEquals("hologram", message.kind)
        assertTrue(message.isConversation)
        assertEquals(false, message.isUser)
    }

    @Test fun runtimeDeltasDecode() {
        val frame = Frames.decode("""{"kind":"runtime","event":{"type":"content.delta","threadId":"t","delta":"Hi","streamKind":"assistant_text"}}""")!!.frame
        assertEquals(RuntimeEvent("content.delta", "t", "Hi", "assistant_text"), (frame as Frame.Runtime).event)
    }
}
