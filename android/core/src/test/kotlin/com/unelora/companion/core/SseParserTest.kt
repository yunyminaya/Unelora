package com.unelora.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SseParserTest {
    private fun events(vararg lines: String): List<String> {
        val parser = SseParser()
        return lines.mapNotNull(parser::feed)
    }

    @Test fun aBlankLineEndsEachEvent() {
        assertEquals(listOf("{\"a\":1}", "{\"b\":2}"), events("data: {\"a\":1}", "", "data: {\"b\":2}", ""))
    }

    @Test fun consecutiveBlankLinesAreNotAnEvent() {
        assertEquals(listOf("x"), events("data: x", "", "", "", ""))
    }

    @Test fun keepalivesAndOtherFieldsAreSkipped() {
        assertEquals(listOf("y"), events(": keepalive", "", "id: 4", "event: message", "data: y", ""))
    }

    @Test fun multiLineDataJoinsWithNewlines() {
        assertEquals(listOf("one\ntwo"), events("data: one", "data: two", ""))
    }

    @Test fun carriageReturnsAreTolerated() {
        assertEquals(listOf("z"), events("data: z\r", "\r"))
    }

    @Test fun nothingIsEmittedUntilTheEventEnds() {
        assertNull(SseParser().feed("data: pending"))
    }
}
