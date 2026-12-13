package com.unelora.companion.core

/** Which conversation a line is about: a bot's thread or a room. */
sealed interface ChatRef {
    val threadId: String
    val name: String
    val color: String

    data class BotChat(val bot: Bot, override val threadId: String, val threadTitle: String? = null) : ChatRef {
        override val name get() = bot.name
        override val color get() = bot.color
    }

    data class RoomChat(val room: Room) : ChatRef {
        override val threadId get() = room.threadId
        override val name get() = room.name
        override val color get() = "silver"
    }
}

data class PendingAsk(val chat: ChatRef, val message: Message, val card: OptionCard) {
    val requestId: String get() = card.requestId.orEmpty()
    val question: String get() = card.subtitle.ifBlank { card.title }
}

data class Updates(val needsYou: List<PendingAsk>, val working: List<ChatRef>, val toReview: List<ChatRef>) {
    val isEmpty: Boolean get() = needsYou.isEmpty() && working.isEmpty() && toReview.isEmpty()
}

fun CompanionState.chats(): List<ChatRef> = bots.filter { it.hidden != true }.flatMap { bot ->
    val threads = bot.openThreads(bot.threadId)
    if (threads.isEmpty()) listOf(ChatRef.BotChat(bot, bot.threadId))
    else threads.map { ChatRef.BotChat(bot, it.threadId, it.title.takeIf { title -> title.isNotBlank() }) }
} + rooms.map { ChatRef.RoomChat(it) }

/** The same three groups as the iOS Updates sheet: what waits on you, what is working, and what to review. */
fun CompanionState.updates(): Updates {
    val chats = chats()
    val asks = chats.mapNotNull { chat ->
        messages(chat.threadId).lastOrNull { it.card?.isPending == true }?.let { PendingAsk(chat, it, it.card!!) }
    }.sortedByDescending { it.message.at }
    val asking = asks.mapTo(HashSet()) { it.chat.threadId }
    val working = chats.filter { chat ->
        chat.threadId !in asking && when (chat) {
            is ChatRef.BotChat -> chat.bot.tasks?.firstOrNull { it.threadId == chat.threadId }?.isWorking
                ?: (chat.threadId == chat.bot.threadId && chat.bot.working)
            is ChatRef.RoomChat -> chat.room.working == true || chat.room.busyBotId != null
        }
    }
    val busy = working.mapTo(HashSet()) { it.threadId }
    val review = chats.filter { chat ->
        chat.threadId !in asking && chat.threadId !in busy && when (chat) {
            is ChatRef.BotChat -> chat.bot.tasks?.firstOrNull { it.threadId == chat.threadId }?.unread
                ?: (chat.threadId == chat.bot.threadId && chat.bot.unread)
            is ChatRef.RoomChat -> chat.room.unread
        } == true
    }
    return Updates(asks, working, review)
}
