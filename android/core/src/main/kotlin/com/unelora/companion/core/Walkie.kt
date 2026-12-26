package com.unelora.companion.core

/**
 * Hold to talk, ported from the iPhone's Walkie.swift: the person's words go to the chat as a message, and once the
 * bot's reply has settled the phone reads it aloud. These are the pure parts: which reply to read, and how to turn
 * Markdown into something a voice can say.
 */
object Walkie {
    /**
     * The reply to read, from the messages the bot added after [baseline]. While the bot still works only a question
     * card is worth reading (it waits on the person); once it is done, every new line is.
     */
    fun settledReply(transcript: List<Message>, baseline: Set<String>, busy: Boolean): String? {
        val fresh = transcript.filter { !it.isUser && it.id !in baseline }
        if (busy) return fresh.lastOrNull { it.kind == "options" }?.let(::spoken)
        val parts = fresh.mapNotNull(::spoken)
        return parts.takeIf { it.isNotEmpty() }?.joinToString("\n\n")
    }

    /** Quiet between two lines about the work, so it never becomes chatter. */
    const val PROGRESS_GAP_MS = 8_000L

    /** What the bot is doing right now, worth saying while the person waits, unless it is what they just heard. */
    fun progress(transcript: List<Message>, baseline: Set<String>, lastSaid: String?): String? =
        transcript.lastOrNull { !it.isUser && it.id !in baseline && it.kind == "activity" }
            ?.tool?.spoken?.trim()?.takeIf { it.isNotEmpty() && it != lastSaid }

    private fun spoken(message: Message): String? = when (message.kind) {
        "options" -> message.card?.let { card ->
            val head = listOf(card.title, card.subtitle).filter { it.isNotBlank() }.joinToString(". ")
            val options = card.tapOptions.takeIf { it.isNotEmpty() }?.let { "Opciones: ${it.joinToString(", ")}." }.orEmpty()
            listOf(head, options).filter { it.isNotBlank() }.joinToString(" ").takeIf { it.isNotBlank() }
        }
        "secret" -> "Necesita una credencial tuya. Abre el chat para escribirla."
        "routine.run" -> message.text?.trim()?.takeIf { it.isNotEmpty() }
        "activity", "screen", "digest", "compaction" -> null
        else -> message.text?.trim()?.takeIf { it.isNotEmpty() }
    }

    /** Markdown to speech: no code, no URLs, no markup, each block a sentence, cut at [limit] with a pointer to the chat. */
    fun speakable(markdown: String, limit: Int = 600): String {
        var text = markdown.replace(Regex("(?s)```.*?```"), "\nCódigo omitido.\n")
        text = text.replace(Regex("!?\\[([^\\]]*)\\]\\([^)]*\\)"), "$1")
        text = text.replace(Regex("https?://\\S+"), "un enlace")
        val lines = text.lines().mapNotNull { raw ->
            val line = raw.trim()
            if (line.isEmpty() || line.matches(Regex("^[-*_=|: ]{3,}$"))) return@mapNotNull null
            val stripped = line
                .replace(Regex("^#{1,6}\\s+"), "")
                .replace(Regex("^>\\s*"), "")
                .replace(Regex("^[-*+]\\s+(\\[[ xX]]\\s+)?"), "")
                .replace(Regex("^\\d+[.)]\\s+"), "")
            sentence(piped(plain(stripped)))
        }
        return truncated(lines.joinToString(" ").replace(Regex("\\s+"), " ").trim(), limit)
    }

    /** Chunks a text-to-speech engine takes comfortably, split at sentence ends. */
    fun utterances(text: String, limit: Int = 320): List<String> {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return emptyList()
        val sentences = trimmed.split(Regex("(?<=[.!?])\\s+")).map { it.trim() }.filter { it.isNotEmpty() }
        val out = mutableListOf<String>()
        var current = ""
        for (piece in sentences.flatMap { wrapped(it, limit) }) {
            current = when {
                current.isEmpty() -> piece
                current.length + 1 + piece.length <= limit -> "$current $piece"
                else -> { out += current; piece }
            }
        }
        if (current.isNotEmpty()) out += current
        return out
    }

    private fun wrapped(sentence: String, limit: Int): List<String> {
        if (sentence.length <= limit) return listOf(sentence)
        val lines = mutableListOf<String>()
        var line = ""
        for (raw in sentence.split(" ")) {
            var word = raw
            while (word.length > limit) {
                if (line.isNotEmpty()) { lines += line; line = "" }
                lines += word.take(limit)
                word = word.drop(limit)
            }
            line = when {
                line.isEmpty() -> word
                line.length + 1 + word.length <= limit -> "$line $word"
                else -> { lines += line; word }
            }
        }
        if (line.isNotEmpty()) lines += line
        return lines
    }

    private fun plain(text: String): String =
        text.replace("**", "").replace("__", "").replace("~~", "").replace("`", "")
            .replace(Regex("(?<!\\w)[*_](.+?)[*_](?!\\w)"), "$1").trim()

    private fun piped(text: String): String =
        if ('|' !in text) text else text.split('|').map { it.trim() }.filter { it.isNotEmpty() }.joinToString(", ")

    private fun sentence(text: String): String? {
        var line = text.trim().trim(',').trim()
        if (line.isEmpty()) return null
        if (line.last() !in ".!?:;") line += "."
        return line
    }

    private fun truncated(text: String, limit: Int): String {
        if (text.length <= limit) return text
        val head = text.take(limit)
        val end = head.indexOfLast { it in ".!?" }
        val cut = when {
            end > limit / 3 -> head.substring(0, end + 1)
            head.lastIndexOf(' ') > 0 -> head.substring(0, head.lastIndexOf(' ')) + "…"
            else -> "$head…"
        }
        return "$cut El resto está en el chat."
    }
}
