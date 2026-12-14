package com.unelora.companion.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** A paired computer. Holds no secret: the device token lives in the platform keystore, keyed by [id]. */
@Serializable
data class Connection(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val routes: List<String>,
    val serverPaired: Boolean = false,
    val scopes: List<String> = emptyList(),
) {
    val canAdminister: Boolean get() = !serverPaired || "admin" in scopes
}

data class PairOutcome(val connection: Connection, val token: String)

class ApiException(val status: Int, override val message: String) : IOException(message) {
    val isUnauthorized: Boolean get() = status == 401
}

class CompanionClient internal constructor(
    val baseUrl: String,
    private val token: String?,
    private val http: OkHttpClient,
    allowRoute: (String) -> Boolean,
) {
    constructor(baseUrl: String, token: String?, http: OkHttpClient = defaultHttp) : this(baseUrl, token, http, RoutePolicy::allows)

    init {
        require(allowRoute(baseUrl)) { RoutePolicy.refusalReason(baseUrl) ?: "route refused" }
    }

    suspend fun health(): Boolean = runCatching {
        val body = call(request("GET", "/api/health"))
        (WireJson.parseToJsonElement(body) as? JsonObject)?.get("app")?.jsonPrimitive?.contentOrNull == "unelora"
    }.getOrDefault(false)

    suspend fun fleet(messages: Int = 50): Fleet =
        Fleet.decode(call(request("GET", "/api/bots", query = mapOf("messages" to "$messages"))))

    suspend fun messages(threadId: String, before: String? = null, limit: Int = 50): ThreadPage {
        val query = buildMap { put("limit", "$limit"); before?.let { put("before", it) } }
        return WireJson.decodeFromString(call(request("GET", "/api/threads/$threadId/messages", query = query)))
    }

    /** Fleet plus the waiting threads the fleet does not carry, so an approval never depends on opening its chat. */
    suspend fun hydrate(messages: Int = 50): Pair<Fleet, Map<String, ThreadPage>> {
        val fleet = fleet(messages)
        val waiting = mutableMapOf<String, ThreadPage>()
        for (bot in fleet.bots) for (task in bot.tasks.orEmpty()) {
            if (task.activity == "waiting-on-you" && task.threadId != bot.threadId && task.threadId !in waiting) {
                waiting[task.threadId] = messages(task.threadId, limit = messages)
            }
        }
        return fleet to waiting
    }

    suspend fun sendToBot(botId: String, text: String, threadId: String? = null) {
        val body = buildMap { put("text", JsonPrimitive(text)); threadId?.let { put("threadId", JsonPrimitive(it)) } }
        call(request("POST", "/api/bots/$botId/messages", body = JsonObject(body)))
    }

    suspend fun sendToRoom(groupId: String, text: String) {
        call(request("POST", "/api/groups/$groupId/messages", body = JsonObject(mapOf("text" to JsonPrimitive(text)))))
    }

    suspend fun uploadImage(data: ByteArray, mime: String = "image/jpeg", uploadId: String? = null): String {
        val query = if (uploadId != null) mapOf("uploadId" to uploadId) else emptyMap()
        val builder = Request.Builder().url(url("/api/attachments", query)).post(data.toRequestBody(mime.toMediaType()))
        token?.let { builder.header("Authorization", "Bearer $it") }
        val body = call(builder.build())
        return (WireJson.parseToJsonElement(body) as? JsonObject)?.get("path")?.jsonPrimitive?.contentOrNull
            ?: throw ApiException(400, "No se pudo subir la imagen.")
    }

    suspend fun sendToBotWithImage(botId: String, text: String, threadId: String?, image: ByteArray, name: String = "Glasses.jpg") {
        val path = uploadImage(image, "image/jpeg")
        sendToBot(botId, withImageTag(text, path, name), threadId)
    }

    suspend fun sendToRoomWithImage(groupId: String, text: String, image: ByteArray, name: String = "Glasses.jpg") {
        val path = uploadImage(image, "image/jpeg")
        sendToRoom(groupId, withImageTag(text, path, name))
    }

    suspend fun sendToBotWithImages(botId: String, text: String, threadId: String?, images: List<Pair<String, ByteArray>>) {
        val tags = mutableListOf<String>()
        for ((name, data) in images) {
            val path = uploadImage(data, "image/jpeg")
            tags.add("<attached-image path=\"$path\" name=\"$name\" />")
        }
        val body = (text.trim() + "\n\n" + tags.joinToString("\n\n")).trim()
        sendToBot(botId, body, threadId)
    }

    suspend fun sendToRoomWithImages(groupId: String, text: String, images: List<Pair<String, ByteArray>>) {
        val tags = mutableListOf<String>()
        for ((name, data) in images) {
            val path = uploadImage(data, "image/jpeg")
            tags.add("<attached-image path=\"$path\" name=\"$name\" />")
        }
        val body = (text.trim() + "\n\n" + tags.joinToString("\n\n")).trim()
        sendToRoom(groupId, body)
    }

    private fun withImageTag(text: String, path: String, name: String): String {
        val tag = "<attached-image path=\"$path\" name=\"$name\" />"
        val trimmed = text.trim()
        return if (trimmed.isEmpty()) tag else trimmed + "\n\n" + tag
    }

    /** Answers an approval or question; returns the computer's outcome, `unavailable` when nothing was waiting. */
    suspend fun respond(threadId: String, requestId: String, behavior: String, message: String? = null, reviewedSha256: String? = null): String? {
        val body = buildMap {
            put("requestId", JsonPrimitive(requestId))
            put("behavior", JsonPrimitive(behavior))
            message?.let { put("message", JsonPrimitive(it)) }
            reviewedSha256?.let { put("reviewedSha256", JsonPrimitive(it)) }
        }
        val text = call(request("POST", "/api/threads/$threadId/respond", body = JsonObject(body)))
        return runCatching { WireJson.decodeFromString<RespondResponse>(text).outcome }.getOrNull()
    }

    /** Answers with the card's own rule: a permission is allow or deny, a question answers with the chosen text. */
    suspend fun answer(threadId: String, card: OptionCard, choice: String): String? {
        val requestId = card.requestId ?: return "unavailable"
        val behavior = card.responseBehavior(choice)
        return if (behavior == "answer") respond(threadId, requestId, behavior, message = choice)
        else respond(threadId, requestId, behavior, reviewedSha256 = if (behavior == "allow") card.skillRequest?.reviewedSha256 else null)
    }

    suspend fun markRead(botId: String, threadId: String?) {
        val body = threadId?.let { JsonObject(mapOf("threadId" to JsonPrimitive(it))) }
        call(request("POST", "/api/bots/$botId/read", body = body))
    }

    suspend fun markRoomRead(groupId: String) {
        call(request("POST", "/api/groups/$groupId/read"))
    }

    /**
     * Starts a Live call: the phone's SDP offer goes to the computer, which creates the voice session with its own key
     * and returns the answer. The two 409s carry structure the plain error drops (no key, somebody already on the
     * line), so they are read first and thrown as [LiveCallStartException].
     */
    suspend fun startLiveCall(botId: String, threadId: String?, sdp: String): LiveCallStart {
        val body = buildMap {
            put("botId", JsonPrimitive(botId))
            put("sdp", JsonPrimitive(sdp))
            put("client", JsonPrimitive("android"))
            threadId?.let { put("threadId", JsonPrimitive(it)) }
        }
        val response = liveStartHttp.newCall(request("POST", "/api/live/session", body = JsonObject(body))).await()
        val text = response.use {
            if (it.code == 409) {
                val refusal = runCatching { WireJson.decodeFromString<LiveCallRefusalBody>(it.peekBody(64_000).string()) }.getOrNull()
                if (refusal?.needsKey == true) throw LiveCallStartException.NeedsKey(refusal.error)
                refusal?.activeCall?.let { active -> throw LiveCallStartException.Busy(active, refusal.error) }
            }
            ensureOk(it)
            it.body?.string().orEmpty()
        }
        return runCatching { WireJson.decodeFromString<LiveCallStart>(text) }.getOrElse {
            throw ApiException(0, "La computadora envió algo que esta app no puede leer.")
        }
    }

    /** Hangs up. A 404 means the computer no longer runs that call, which is what the caller wanted: null. */
    suspend fun endLiveCall(callId: String): LiveCallState? = try {
        val text = call(request("POST", "/api/live/call/end", body = JsonObject(mapOf("callId" to JsonPrimitive(callId)))))
        WireJson.decodeFromString<LiveCallEnvelope>(text).call
    } catch (error: ApiException) {
        if (error.status == 404) null else throw error
    }

    /** The call the computer runs right now, if any; a phone that connects mid-call asks once after hydrating. */
    suspend fun liveCall(): LiveCallState? =
        WireJson.decodeFromString<LiveCallEnvelope>(call(request("GET", "/api/live/call"))).call

    suspend fun logout() {
        call(request("POST", "/api/auth/logout"))
    }

    /** The live event stream, resuming after [cursor]. Screens stay off: they are a desktop capture every few seconds. */
    fun events(cursor: String?): Flow<StreamFrame> = channelFlow {
        val query = buildMap { put("screens", "off"); cursor?.let { put("since", it) } }
        val request = request("GET", "/api/events", query = query).newBuilder().header("Accept", "text/event-stream").build()
        val call = streamingHttp(http).newCall(request)
        val cancelOnClose = launch { try { awaitCancellation() } finally { call.cancel() } }
        try {
            withContext(Dispatchers.IO) {
                call.execute().use { response ->
                    ensureOk(response)
                    val source = response.body?.source() ?: throw ApiException(response.code, "El evento llegó vacío.")
                    val parser = SseParser()
                    while (true) {
                        ensureActive()
                        val line = source.readUtf8Line() ?: break
                        parser.feed(line)?.let { data -> Frames.decode(data)?.let { frame -> send(frame) } }
                    }
                }
            }
        } catch (error: IOException) {
            // Stopping the collector cancels the call, which ends the blocking read with an IOException or an early
            // end of the stream: that is the stop, not a dropped connection.
            if (call.isCanceled()) throw CancellationException("event stream stopped").apply { initCause(error) }
            throw error
        }
        if (call.isCanceled()) throw CancellationException("event stream stopped")
        cancelOnClose.cancel()
        close(IOException("La conexión con la computadora se cerró."))
    }

    private fun url(path: String, query: Map<String, String>): HttpUrl {
        val builder = baseUrl.toHttpUrl().newBuilder()
        path.trimStart('/').split('/').forEach { builder.addPathSegment(it) }
        query.forEach { (k, v) -> builder.addQueryParameter(k, v) }
        return builder.build()
    }

    internal fun request(method: String, path: String, query: Map<String, String> = emptyMap(), body: JsonObject? = null): Request {
        val builder = Request.Builder().url(url(path, query))
        token?.let { builder.header("Authorization", "Bearer $it") }
        val payload = when {
            body != null -> WireJson.encodeToString(body).toRequestBody(JSON)
            method == "GET" -> null
            else -> "{}".toRequestBody(JSON)
        }
        return builder.method(method, payload).build()
    }

    /** The computer creates the voice session (up to 20 s) before it answers; the usual 20 s would give up first. */
    private val liveStartHttp: OkHttpClient by lazy { http.newBuilder().readTimeout(35, TimeUnit.SECONDS).callTimeout(40, TimeUnit.SECONDS).build() }

    private suspend fun call(request: Request, client: OkHttpClient = http): String {
        val response = client.newCall(request).await()
        return response.use { ensureOk(it); it.body?.string().orEmpty() }
    }

    companion object {
        private val JSON = "application/json".toMediaType()

        val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()

        /** The harness sends a keepalive every 25 seconds, so a quiet stream must outlast a call-and-answer timeout. */
        private fun streamingHttp(base: OkHttpClient): OkHttpClient = base.newBuilder().readTimeout(90, TimeUnit.SECONDS).build()

        private fun ensureOk(response: Response) {
            if (response.isSuccessful) return
            val message = runCatching { WireJson.decodeFromString<ApiErrorBody>(response.peekBody(64_000).string()).error }.getOrNull()
            throw ApiException(response.code, message ?: defaultMessage(response.code))
        }

        private fun defaultMessage(code: Int): String = when (code) {
            401 -> "Este dispositivo no está emparejado con esa computadora."
            403 -> "Eso solo se puede hacer en la computadora."
            404 -> "Eso ya no está."
            409 -> "El bot está ocupado; detenlo primero."
            else -> "La computadora respondió con el código $code."
        }

        /**
         * Redeems an invite against the first route that answers as Unelora. Only routes [RoutePolicy] allows are
         * ever dialed, so the one-time credential cannot leave the phone in cleartext.
         */
        suspend fun pair(invite: PairingInvite, deviceName: String, http: OkHttpClient = defaultHttp): PairOutcome =
            pair(invite, deviceName, http, RoutePolicy::allows)

        internal suspend fun pair(invite: PairingInvite, deviceName: String, http: OkHttpClient, allowRoute: (String) -> Boolean): PairOutcome {
            if (invite.routes.isEmpty()) {
                throw ApiException(0, RoutePolicy.refusalReason(invite.refused.firstOrNull() ?: "") ?: "No hay ninguna dirección segura para conectar.")
            }
            var lastError: Exception? = null
            for (route in invite.routes) {
                if (!allowRoute(route)) continue
                val probe = CompanionClient(route, null, http.newBuilder().connectTimeout(5, TimeUnit.SECONDS).readTimeout(5, TimeUnit.SECONDS).build(), allowRoute)
                if (!probe.health()) continue
                val client = CompanionClient(route, null, http, allowRoute)
                try {
                    return when (invite.kind) {
                        PairingKind.ServerCode -> {
                            val body = JsonObject(mapOf(
                                "code" to JsonPrimitive(invite.credential),
                                "label" to JsonPrimitive(deviceName),
                                "attemptId" to JsonPrimitive(UUID.randomUUID().toString()),
                            ))
                            val answer = WireJson.decodeFromString<ServerPairResponse>(client.call(client.request("POST", "/api/auth/pair", body = body)))
                            PairOutcome(
                                Connection(name = answer.environment.label.ifBlank { invite.name ?: route }, routes = invite.routes,
                                    serverPaired = true, scopes = answer.session.scopes),
                                answer.token,
                            )
                        }
                        PairingKind.CompanionCredential -> {
                            val key = if (invite.credential.length == 6 && invite.credential.all(Char::isDigit)) "code" else "credential"
                            val body = JsonObject(mapOf(
                                key to JsonPrimitive(invite.credential),
                                "deviceName" to JsonPrimitive(deviceName),
                                "pairRequestId" to JsonPrimitive(UUID.randomUUID().toString()),
                            ))
                            val answer = WireJson.decodeFromString<PairResponse>(client.call(client.request("POST", "/api/pair", body = body)))
                            val advertised = answer.endpoints.orEmpty().mapNotNull {
                                runCatching { WireJson.decodeFromJsonElement(Endpoint.serializer(), it) }.getOrNull()
                            }.sortedBy { it.priority }.map { it.url.trimEnd('/') }.filter(allowRoute)
                            PairOutcome(
                                Connection(name = answer.serverName.ifBlank { invite.name ?: route },
                                    routes = (listOf(route) + invite.routes + advertised).distinct()),
                                answer.token,
                            )
                        }
                    }
                } catch (error: ApiException) {
                    throw error
                } catch (error: Exception) {
                    lastError = error
                }
            }
            throw ApiException(0, lastError?.message?.let { "No se pudo emparejar: $it" }
                ?: "No se pudo llegar a la computadora. Asegúrate de que esté encendida con Unelora abierto.")
        }
    }
}

private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) = continuation.resume(response)
        override fun onFailure(call: Call, e: IOException) {
            if (!continuation.isCancelled) continuation.resumeWithException(e)
        }
    })
    continuation.invokeOnCancellation { runCatching { cancel() } }
}
