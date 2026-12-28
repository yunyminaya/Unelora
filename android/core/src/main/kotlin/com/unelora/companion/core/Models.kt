package com.unelora.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/** The harness gains fields and kinds on its own schedule; an unknown one must never fail a decode. */
val WireJson: Json = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    explicitNulls = false
    isLenient = true
}

@Serializable
data class SkillRequest(val reviewedSha256: String? = null)

@Serializable
data class QuestionRequest(val questions: List<JsonElement> = emptyList())

@Serializable
data class OptionCard(
    val title: String = "",
    val subtitle: String = "",
    val options: List<String> = emptyList(),
    val answered: String? = null,
    val dismissed: Boolean? = null,
    val requestId: String? = null,
    val tool: String? = null,
    val held: String? = null,
    val allowKey: String? = null,
    val skillRequest: SkillRequest? = null,
    val questionRequest: QuestionRequest? = null,
    val answeredText: String? = null,
    val expired: Boolean? = null,
    val requestType: String? = null,
) {
    val isPending: Boolean
        get() = requestId != null && answered == null && dismissed != true && expired != true

    val isPermission: Boolean get() = tool != null

    /** Cards the phone can settle with one tap. A reviewed skill and a structured question need their own screens. */
    val tapOptions: List<String>
        get() = if (isPending && skillRequest == null && questionRequest?.questions.isNullOrEmpty()) options else emptyList()

    fun responseBehavior(choice: String): String = responseBehavior(choice, isPermission)

    companion object {
        fun responseBehavior(choice: String, isPermission: Boolean): String =
            if (!isPermission) "answer" else if (isRefusal(choice)) "deny" else "allow"

        fun isRefusal(choice: String): Boolean =
            choice.trim().lowercase() in setOf("deny", "cancel", "dismiss", "skip")
    }
}

@Serializable
data class ToolActivity(val name: String? = null, val summary: String? = null, val spoken: String? = null)

@Serializable
data class Sender(val botId: String = "", val name: String = "", val color: String = "")

@Serializable
data class Attachment(val kind: String = "", val path: String? = null, val mime: String? = null, val name: String? = null)

@Serializable
data class Message(
    val id: String,
    val role: String = "bot",
    val kind: String = "text",
    val at: Double = 0.0,
    val text: String? = null,
    val turnId: String? = null,
    val turnTerminal: Boolean? = null,
    val card: OptionCard? = null,
    val tool: ToolActivity? = null,
    val parentId: String? = null,
    val queueId: String? = null,
    val from: Sender? = null,
    val via: String? = null,
    val hasImage: Boolean? = null,
    val attachments: List<Attachment>? = null,
) {
    val isUser: Boolean get() = role == "user"

    /** Lines a person reads in the transcript. Tool logs, digests and screens stay on the computer in phase one. */
    val isConversation: Boolean
        get() = kind == "text" || kind == "options" || (kind !in KNOWN_KINDS && !text.isNullOrBlank())

    companion object {
        val KNOWN_KINDS = setOf("text", "options", "activity", "screen", "secret", "digest", "compaction", "routine.run")
    }
}

@Serializable
data class BotTask(
    val threadId: String,
    val title: String = "",
    val createdAt: Double = 0.0,
    val busy: Boolean? = null,
    val activity: String? = null,
    val unread: Boolean? = null,
    val closedBy: JsonElement? = null,
    val snoozedUntil: Double? = null,
    val archivedAt: Double? = null,
    val updatedAt: Double? = null,
) {
    val isWorking: Boolean get() = activity == "working" || activity == "running" || busy == true

    fun isSnoozed(nowMs: Double = System.currentTimeMillis().toDouble()): Boolean =
        snoozedUntil?.let { it == 0.0 || it > nowMs } ?: false

    fun demandsAttention(): Boolean =
        isWorking || unread == true || activity in setOf("waiting-on-you", "waiting", "queued")
}

@Serializable
data class Bot(
    val id: String,
    val threadId: String,
    val name: String = "",
    val title: String = "",
    val description: String = "",
    val color: String = "silver",
    val avatarUrl: String? = null,
    val unread: Boolean = false,
    val createdAt: Double = 0.0,
    val busy: Boolean? = null,
    val activity: String? = null,
    val pinned: Boolean? = null,
    val hidden: Boolean? = null,
    val section: String? = null,
    val chiefOfStaff: Boolean? = null,
    val tasks: List<BotTask>? = null,
    val messages: List<Message>? = null,
    val activeLeafId: String? = null,
    val hasMore: Boolean? = null,
) {
    val working: Boolean get() = busy == true || activity == "working"
    val waitingOnYou: Boolean get() = activity == "waiting-on-you" || tasks.orEmpty().any { it.activity == "waiting-on-you" }

    /** Closed, archived and snoozed threads fold away unless they still need attention, as on iOS. */
    fun openThreads(selectedThreadId: String? = null): List<BotTask> =
        tasks.orEmpty().filter { task ->
            task.threadId == selectedThreadId || task.demandsAttention() ||
                !(task.closedBy != null || task.archivedAt != null || task.isSnoozed())
        }.sortedByDescending { it.updatedAt ?: it.createdAt }
}

@Serializable
data class Room(
    val id: String,
    val threadId: String,
    val name: String = "",
    val memberIds: List<String> = emptyList(),
    val bulletin: String = "",
    val unread: Boolean = false,
    val createdAt: Double = 0.0,
    val dm: Boolean? = null,
    val section: String? = null,
    val busyBotId: String? = null,
    val working: Boolean? = null,
    val messages: List<Message>? = null,
    val hasMore: Boolean? = null,
)

data class Fleet(val bots: List<Bot>, val groups: List<Room>) {
    companion object {
        /** One malformed bot or room costs only itself, never the roster. */
        fun decode(text: String): Fleet {
            val root = WireJson.parseToJsonElement(text) as? JsonObject ?: return Fleet(emptyList(), emptyList())
            return Fleet(lossy(root["bots"]), lossy(root["groups"]))
        }

        private inline fun <reified T> lossy(element: JsonElement?): List<T> =
            (element as? JsonArray).orEmpty().mapNotNull { runCatching { WireJson.decodeFromJsonElement<T>(it) }.getOrNull() }
    }
}

@Serializable
data class ThreadPage(val messages: List<Message> = emptyList(), val hasMore: Boolean? = null, val activeLeafId: String? = null)

@Serializable
data class PairedDevice(val id: String, val name: String = "", val createdAt: Double = 0.0, val lastSeenAt: Double = 0.0)

@Serializable
data class PairResponse(
    val token: String,
    val device: PairedDevice,
    val serverName: String,
    val hosts: List<String>? = null,
    val endpoints: List<JsonElement>? = null,
)

@Serializable
data class ServerSession(val id: String, val label: String = "", val scopes: List<String> = emptyList(), val expiresAt: Double? = null) {
    val isAdmin: Boolean get() = "admin" in scopes
}

@Serializable
data class ServerEnvironment(val environmentId: String, val label: String = "", val platform: String? = null, val version: String? = null)

@Serializable
data class ServerPairResponse(val token: String, val session: ServerSession, val environment: ServerEnvironment)

@Serializable
data class ApiErrorBody(val error: String? = null)

@Serializable
data class RespondResponse(val outcome: String? = null)
