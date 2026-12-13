package com.unelora.companion.core

/** Everything the phone knows about one computer, folded from a hydration and the frames after it. */
data class CompanionState(
    val bots: List<Bot> = emptyList(),
    val rooms: List<Room> = emptyList(),
    val threads: Map<String, List<Message>> = emptyMap(),
    val hasMore: Map<String, Boolean> = emptyMap(),
    val streaming: Map<String, String> = emptyMap(),
    val cursor: String? = null,
    val hydrated: Boolean = false,
    /** The computer's current Live call, whoever holds it; null when the line is free or not yet known. */
    val liveCall: LiveCallState? = null,
) {
    fun bot(id: String): Bot? = bots.firstOrNull { it.id == id }
    fun room(id: String): Room? = rooms.firstOrNull { it.id == id }
    fun messages(threadId: String): List<Message> = threads[threadId].orEmpty()

    fun hydrated(fleet: Fleet, extra: Map<String, ThreadPage> = emptyMap()): CompanionState {
        val nextThreads = threads.toMutableMap()
        val nextMore = hasMore.toMutableMap()
        for (bot in fleet.bots) bot.messages?.let { nextThreads[bot.threadId] = it; nextMore[bot.threadId] = bot.hasMore == true }
        for (room in fleet.groups) room.messages?.let { nextThreads[room.threadId] = it; nextMore[room.threadId] = room.hasMore == true }
        for ((threadId, page) in extra) { nextThreads[threadId] = page.messages; nextMore[threadId] = page.hasMore == true }
        return copy(
            bots = fleet.bots.map { it.copy(messages = null) },
            rooms = fleet.groups.map { it.copy(messages = null) },
            threads = nextThreads,
            hasMore = nextMore,
            streaming = emptyMap(),
            hydrated = true,
        )
    }

    fun withPage(threadId: String, page: ThreadPage, older: Boolean): CompanionState {
        val existing = threads[threadId].orEmpty()
        val merged = if (older) (page.messages + existing).distinctBy { it.id } else mergeNewest(existing, page.messages)
        return copy(threads = threads + (threadId to merged), hasMore = hasMore + (threadId to (page.hasMore == true)))
    }

    fun apply(stream: StreamFrame): CompanionState {
        val next = apply(stream.frame)
        val seq = stream.seq ?: return next
        val streamId = next.cursor?.substringBefore(':') ?: return next
        return next.copy(cursor = "$streamId:$seq")
    }

    fun apply(frame: Frame): CompanionState = when (frame) {
        is Frame.Hello -> copy(cursor = frame.cursor)
        is Frame.MessageAdded -> upsert(frame.threadId, frame.message).let { state ->
            if (!frame.message.isUser && frame.message.kind == "text") state.copy(streaming = state.streaming - frame.threadId) else state
        }
        is Frame.MessagePatched -> upsert(frame.threadId, frame.message)
        is Frame.BotChanged -> copy(bots = replace(bots, frame.bot.copy(messages = null)) { it.id == frame.bot.id })
        is Frame.BotDeleted -> copy(bots = bots.filterNot { it.id == frame.botId })
        is Frame.RoomChanged -> copy(rooms = replace(rooms, frame.room.copy(messages = null)) { it.id == frame.room.id })
        is Frame.RoomDeleted -> copy(rooms = rooms.filterNot { it.id == frame.groupId })
        is Frame.Runtime -> runtime(frame.event)
        is Frame.LiveCall -> copy(liveCall = frame.call?.takeIf { it.isRunning })
        is Frame.ThreadLeaf, is Frame.Notify, Frame.Config, is Frame.Unknown -> this
    }

    private fun runtime(event: RuntimeEvent): CompanionState = when (event.type) {
        "content.delta" -> if (event.streamKind == "assistant_text" && !event.delta.isNullOrEmpty())
            copy(streaming = streaming + (event.threadId to (streaming[event.threadId].orEmpty() + event.delta)))
        else this
        "turn.completed", "turn.failed", "turn.aborted" -> copy(streaming = streaming - event.threadId)
        else -> this
    }

    private fun upsert(threadId: String, message: Message): CompanionState {
        val list = threads[threadId].orEmpty()
        val index = list.indexOfFirst { it.id == message.id }
        val next = if (index >= 0) list.toMutableList().also { it[index] = message } else list + message
        return copy(threads = threads + (threadId to next))
    }

    private fun mergeNewest(existing: List<Message>, newest: List<Message>): List<Message> {
        val ids = newest.mapTo(HashSet()) { it.id }
        return (existing.filterNot { it.id in ids } + newest).sortedBy { it.at }
    }

    private fun <T> replace(list: List<T>, item: T, match: (T) -> Boolean): List<T> {
        val index = list.indexOfFirst(match)
        return if (index >= 0) list.toMutableList().also { it[index] = item } else list + item
    }
}
