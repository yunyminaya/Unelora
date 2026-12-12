package com.unelora.companion.core

/**
 * Server-sent events, fed one line at a time. A blank line ends an event, so consecutive newlines must
 * never be folded together: the iOS app lost every frame that way once.
 */
class SseParser {
    private val data = StringBuilder()
    private var hasData = false

    /** Returns the event's data when [line] completes one. Comments (keepalives) and other fields are skipped. */
    fun feed(line: String): String? {
        val clean = line.removeSuffix("\r")
        if (clean.isEmpty()) {
            if (!hasData) return null
            val event = data.toString()
            data.clear()
            hasData = false
            return event
        }
        if (clean.startsWith(":")) return null
        val colon = clean.indexOf(':')
        val field = if (colon < 0) clean else clean.substring(0, colon)
        if (field != "data") return null
        var value = if (colon < 0) "" else clean.substring(colon + 1)
        if (value.startsWith(" ")) value = value.substring(1)
        if (hasData) data.append('\n')
        data.append(value)
        hasData = true
        return null
    }
}
