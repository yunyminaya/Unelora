package com.unelora.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

/** What the phone shows the watch. No address, token or transcript ever crosses. */
@Serializable
data class WatchSnapshot(
    val paired: Boolean = false,
    val agents: List<Agent> = emptyList(),
    val asks: List<Ask> = emptyList(),
) {
    @Serializable
    data class Agent(val id: String, val name: String, val color: String, val working: Boolean)

    @Serializable
    data class Ask(val id: String, val threadId: String, val agent: String, val color: String, val question: String, val options: List<String>)

    companion object {
        fun of(state: CompanionState?, paired: Boolean): WatchSnapshot {
            if (state == null) return WatchSnapshot(paired = paired)
            return WatchSnapshot(
                paired = paired,
                agents = state.bots.filter { it.hidden != true }.map { Agent(it.id, it.name, it.color, it.working || it.tasks.orEmpty().any { task -> task.isWorking }) },
                asks = state.updates().needsYou.filter { it.card.tapOptions.isNotEmpty() }.map { ask ->
                    Ask(ask.requestId, ask.chat.threadId, ask.chat.name, ask.chat.color, ask.question.take(600), ask.card.tapOptions)
                },
            )
        }
    }
}

@Serializable
data class WatchCommand(
    val id: String,
    val kind: String,
    val text: String? = null,
    val agentId: String? = null,
    val requestId: String? = null,
    val threadId: String? = null,
    val choice: String? = null,
    /** A SEND whose settled reply the phone sends back for the watch to read aloud. */
    val speak: Boolean? = null,
) {
    companion object {
        const val SEND = "send"
        const val SEND_ALL = "sendAll"
        const val ANSWER = "answer"
        const val REFRESH = "refresh"
    }
}

/** A bot's settled reply, already made speakable, sent to the watch after a SEND with `speak`. */
@Serializable
data class WatchSpoken(val id: String, val agent: String, val text: String)

@Serializable
data class WatchResult(val id: String, val outcome: String, val reached: Int = 0, val of: Int = 0) {
    companion object {
        const val DONE = "done"
        const val GONE = "gone"
        const val FAILED = "failed"
    }
}

object WatchWire {
    const val SNAPSHOT_PATH = "/unelora/snapshot"
    const val COMMAND_PATH = "/unelora/command"
    const val RESULT_PATH = "/unelora/result"
    const val SPOKEN_PATH = "/unelora/spoken"
    const val TEXT_LIMIT = 4_000

    fun encode(snapshot: WatchSnapshot): ByteArray = WireJson.encodeToString(snapshot).encodeToByteArray()
    fun encode(command: WatchCommand): ByteArray = WireJson.encodeToString(command).encodeToByteArray()
    fun encode(result: WatchResult): ByteArray = WireJson.encodeToString(result).encodeToByteArray()

    fun snapshot(bytes: ByteArray): WatchSnapshot? = runCatching { WireJson.decodeFromString<WatchSnapshot>(bytes.decodeToString()) }.getOrNull()
    fun command(bytes: ByteArray): WatchCommand? = runCatching { WireJson.decodeFromString<WatchCommand>(bytes.decodeToString()) }.getOrNull()
    fun encode(spoken: WatchSpoken): ByteArray = WireJson.encodeToString(spoken).encodeToByteArray()
    fun spoken(bytes: ByteArray): WatchSpoken? = runCatching { WireJson.decodeFromString<WatchSpoken>(bytes.decodeToString()) }.getOrNull()
    fun result(bytes: ByteArray): WatchResult? = runCatching { WireJson.decodeFromString<WatchResult>(bytes.decodeToString()) }.getOrNull()
}

/** Runs a watch command on the phone, which holds the token. The watch never talks to the computer itself. */
class WatchCommandRunner(private val client: CompanionClient) {
    suspend fun run(command: WatchCommand, state: CompanionState): WatchResult {
        val text = command.text?.trim()?.take(WatchWire.TEXT_LIMIT)
        return try {
            when (command.kind) {
                WatchCommand.SEND -> {
                    val bot = state.bot(command.agentId.orEmpty()) ?: return WatchResult(command.id, WatchResult.GONE)
                    if (text.isNullOrEmpty()) return WatchResult(command.id, WatchResult.FAILED)
                    client.sendToBot(bot.id, text, bot.threadId)
                    WatchResult(command.id, WatchResult.DONE, 1, 1)
                }
                WatchCommand.SEND_ALL -> {
                    val bots = state.bots.filter { it.hidden != true }
                    if (text.isNullOrEmpty() || bots.isEmpty()) return WatchResult(command.id, WatchResult.FAILED)
                    val reached = bots.count { bot -> runCatching { client.sendToBot(bot.id, text, bot.threadId) }.isSuccess }
                    WatchResult(command.id, if (reached > 0) WatchResult.DONE else WatchResult.FAILED, reached, bots.size)
                }
                WatchCommand.ANSWER -> {
                    val ask = state.updates().needsYou.firstOrNull {
                        it.requestId == command.requestId && it.chat.threadId == command.threadId
                    } ?: return WatchResult(command.id, WatchResult.GONE)
                    val choice = command.choice ?: return WatchResult(command.id, WatchResult.FAILED)
                    if (choice !in ask.card.tapOptions) return WatchResult(command.id, WatchResult.GONE)
                    val outcome = client.answer(ask.chat.threadId, ask.card, choice)
                    WatchResult(command.id, if (outcome == "unavailable") WatchResult.GONE else WatchResult.DONE, 1, 1)
                }
                else -> WatchResult(command.id, WatchResult.FAILED)
            }
        } catch (error: Exception) {
            WatchResult(command.id, WatchResult.FAILED)
        }
    }
}
