package com.unelora.companion.core

/** What the person had this phone do without an agent, kept until the next words to one, so the agents remember it too. */
class PhoneJournal(private val load: () -> String, private val save: (String) -> Unit) {
    /** Security: what other apps show on the screen is not kept. */
    @Synchronized fun add(order: PhoneOrder, said: String, at: String) {
        if (order == PhoneOrder.ReadScreen) return
        save((lines() + "$at: ${said.replace(Regex("\\s+"), " ").take(160)}").takeLast(LIMIT).joinToString("\n"))
    }

    fun pending(): String = lines().takeIf { it.isNotEmpty() }?.joinToString("\n", prefix = OPENING).orEmpty()
    /** Only once the words reached the computer. */
    @Synchronized fun told(note: String) {
        val sent = note.removePrefix(OPENING).lines().toSet()
        save(lines().filter { it !in sent }.joinToString("\n"))
    }

    private fun lines() = load().lines().filter { it.isNotBlank() }

    companion object {
        const val LIMIT = 30
        const val OPENING = "\n\n(Para tu memoria, lo que hice por voz en mi teléfono sin pasar por ti; no tienes que contestarlo:\n"
    }
}
