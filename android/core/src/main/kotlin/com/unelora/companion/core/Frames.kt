package com.unelora.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

@Serializable
data class NotificationFrame(
    val kind: String = "",
    val botId: String = "",
    val botName: String = "",
    val threadId: String = "",
    val title: String = "",
    val body: String = "",
) {
    val isBlocking: Boolean get() = kind == "approval" || kind == "question"
}

@Serializable
data class RuntimeEvent(val type: String = "", val threadId: String = "", val delta: String? = null, val streamKind: String? = null)

sealed interface Frame {
    data class Hello(val cursor: String, val resumed: Boolean) : Frame
    data class MessageAdded(val threadId: String, val message: Message) : Frame
    data class MessagePatched(val threadId: String, val message: Message) : Frame
    data class ThreadLeaf(val threadId: String, val activeLeafId: String?) : Frame
    data class BotChanged(val bot: Bot) : Frame
    data class BotDeleted(val botId: String) : Frame
    data class RoomChanged(val room: Room) : Frame
    data class RoomDeleted(val groupId: String) : Frame
    data class Notify(val notification: NotificationFrame) : Frame
    data class Runtime(val event: RuntimeEvent) : Frame
    data object Config : Frame
    /** The computer's one call line: [call] null means the line is free. */
    data class LiveCall(val botId: String, val threadId: String, val call: LiveCallState?) : Frame
    data class Unknown(val kind: String) : Frame
}

data class StreamFrame(val frame: Frame, val seq: Int?)

object Frames {
    /** An unknown or unreadable frame folds to [Frame.Unknown]; a phone from last month keeps its stream. */
    fun decode(data: String): StreamFrame? {
        val root = runCatching { WireJson.parseToJsonElement(data) as? JsonObject }.getOrNull() ?: return null
        val kind = root.string("kind") ?: return null
        val seq = (root["seq"] as? JsonElement)?.takeIf { it !is JsonNull }?.let { runCatching { it.jsonPrimitive.intOrNull }.getOrNull() }
        val frame = runCatching { frame(kind, root) }.getOrNull() ?: Frame.Unknown(kind)
        return StreamFrame(frame, seq)
    }

    private fun frame(kind: String, root: JsonObject): Frame = when (kind) {
        "hello" -> Frame.Hello(root.string("cursor")!!, root["resumed"]?.jsonPrimitive?.contentOrNull == "true")
        "message" -> Frame.MessageAdded(root.string("threadId")!!, WireJson.decodeFromJsonElement(root["message"]!!))
        "message.patch" -> Frame.MessagePatched(root.string("threadId")!!, WireJson.decodeFromJsonElement(root["message"]!!))
        "thread" -> Frame.ThreadLeaf(root.string("threadId")!!, root.string("activeLeafId"))
        "bot" -> Frame.BotChanged(WireJson.decodeFromJsonElement(root["bot"]!!))
        "bot.deleted" -> Frame.BotDeleted(root.string("botId")!!)
        "group" -> Frame.RoomChanged(WireJson.decodeFromJsonElement(root["group"]!!))
        "group.deleted" -> Frame.RoomDeleted(root.string("groupId")!!)
        "notify" -> Frame.Notify(WireJson.decodeFromJsonElement(root["notification"]!!))
        "runtime" -> Frame.Runtime(WireJson.decodeFromJsonElement(root["event"]!!))
        "config" -> Frame.Config
        "live.call" -> liveCallFrame(root)
        else -> Frame.Unknown(kind)
    }

    private fun JsonObject.string(key: String): String? =
        (this[key] as? JsonElement)?.takeIf { it !is JsonNull }?.let { runCatching { it.jsonPrimitive.contentOrNull }.getOrNull() }
}
