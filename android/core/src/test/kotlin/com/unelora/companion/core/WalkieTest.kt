package com.unelora.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WalkieTest {
    private fun bot(id: String, text: String, kind: String = "text", card: OptionCard? = null) = Message(id = id, role = "bot", kind = kind, text = text, card = card)

    @Test fun readsOnlyTheBotsNewLinesOnceItIsDone() {
        val transcript = listOf(bot("old", "Antes"), Message(id = "u1", role = "user", text = "Hola"), bot("n1", "Uno"), bot("n2", "Dos"), bot("a", "", kind = "activity"))
        assertEquals("Uno\n\nDos", Walkie.settledReply(transcript, setOf("old"), busy = false))
        assertNull(Walkie.settledReply(transcript, setOf("old"), busy = true))
        assertNull(Walkie.settledReply(transcript.take(2), setOf("old"), busy = false))
    }

    @Test fun aQuestionIsReadWhileTheBotWaits() {
        val card = WireJson.decodeFromString(OptionCard.serializer(), """{"title":"¿Publico?","options":["Publicar","Esperar"],"requestId":"r1"}""")
        val transcript = listOf(bot("n1", "Pensando"), bot("q", "", kind = "options", card = card))
        assertEquals("¿Publico? Opciones: Publicar, Esperar.", Walkie.settledReply(transcript, emptySet(), busy = true))
    }

    @Test fun theWorkIsToldOnceWhileThePersonWaits() {
        fun step(id: String, words: String?) = Message(id = id, role = "bot", kind = "activity", tool = ToolActivity(name = "x", spoken = words))
        val transcript = listOf(step("old", "buscando"), step("n1", "leyendo un archivo"), bot("n2", "Voy por partes"))
        assertEquals("leyendo un archivo", Walkie.progress(transcript, setOf("old"), null))
        assertNull(Walkie.progress(transcript, setOf("old"), "leyendo un archivo"))
        assertNull(Walkie.progress(transcript.take(1), setOf("old"), null))
        assertNull(Walkie.progress(transcript + step("n3", null), setOf("old"), null))
    }

    @Test fun markdownBecomesSpeech() {
        val spoken = Walkie.speakable("# Hecho\n\n- **Uno** con [enlace](https://x.y)\n- Dos\n\n```js\nx()\n```\nVer https://a.b/c")
        assertEquals("Hecho. Uno con enlace. Dos. Código omitido. Ver un enlace.", spoken)
        assertEquals("a, b.", Walkie.speakable("| a | b |\n|---|---|"))
        val long = Walkie.speakable("Frase larga. ".repeat(100), limit = 100)
        assertTrue(long.endsWith("El resto está en el chat."))
    }

    @Test fun utterancesSplitAtSentencesWithinTheLimit() {
        val parts = Walkie.utterances("Uno dos. Tres cuatro. " + "x".repeat(50), limit = 20)
        assertTrue(parts.all { it.length <= 20 })
        assertEquals(listOf("Uno dos.", "Tres cuatro."), parts.take(2))
        assertEquals(emptyList<String>(), Walkie.utterances("  "))
    }
}
