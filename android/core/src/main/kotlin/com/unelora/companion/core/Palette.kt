package com.unelora.companion.core

/** The bot colors the desktop and the iOS app use, as opaque ARGB. */
object Palette {
    private val argb = mapOf(
        "green" to 0xFF009957,
        "blue" to 0xFF377FE6,
        "red" to 0xFFD94B52,
        "orange" to 0xFFE78531,
        "purple" to 0xFF8057C8,
        "cyan" to 0xFF0EA5C6,
        "pink" to 0xFFD84F8B,
        "yellow" to 0xFFD8A729,
        "teal" to 0xFF01A492,
        "coral" to 0xFFE5634E,
    )

    fun argb(name: String): Long = argb[name] ?: 0xFF8E8E93
}
