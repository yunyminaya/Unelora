package com.unelora.companion

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network as PhoneNetwork
import android.os.Build
import com.unelora.companion.core.ApiException
import com.unelora.companion.core.ChatRef
import com.unelora.companion.core.CompanionClient
import com.unelora.companion.core.CompanionState
import com.unelora.companion.core.Connection
import com.unelora.companion.core.Frame
import com.unelora.companion.core.OptionCard
import com.unelora.companion.core.PairingInvite
import com.unelora.companion.core.RoutePolicy
import com.unelora.companion.core.WatchCommand
import com.unelora.companion.core.Walkie
import com.unelora.companion.core.WatchCommandRunner
import com.unelora.companion.core.WatchResult
import com.unelora.companion.core.WatchSnapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.min

data class SessionUi(
    val connection: Connection? = null,
    val state: CompanionState = CompanionState(),
    val live: Boolean = false,
    val problem: String? = null,
    val pairing: Boolean = false,
) {
    val paired: Boolean get() = connection != null
}

/** One paired computer: its token, its live state and every action the screens and the watch can take. */
class Session(
    private val context: Context,
    private val scope: CoroutineScope,
    private val vault: Vault,
    val watchBridge: WatchBridge,
) {
    private val _ui = MutableStateFlow(SessionUi(connection = vault.connection()))
    val ui: StateFlow<SessionUi> = _ui.asStateFlow()

    private var client: CompanionClient? = null

    /** Live calls hang up before this phone leaves its computer, and at once when the computer refuses it. */
    interface LiveHooks {
        fun leavingComputer()
        fun signedOut()
    }
    var liveHooks: LiveHooks? = null

    /** The client for the computer this phone talks to now, for the Live call controller. */
    fun liveClient(): CompanionClient? = client
    private var routeIndex = 0
    private var streamJob: Job? = null

    init {
        client = buildClient()
        publishToWatch()
        watchNetwork()
    }

    private var phoneNetwork: PhoneNetwork? = null

    /** A stream opened over the previous network is dead, but says so only when its 90-second read timeout runs out. */
    private fun watchNetwork() {
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return
        manager.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: PhoneNetwork) {
                scope.launch {
                    val previous = phoneNetwork
                    phoneNetwork = network
                    if (previous != null && previous != network && streamJob?.isActive == true) {
                        stop()
                        start()
                    }
                }
            }
        })
    }

    fun start() {
        if (client == null || streamJob?.isActive == true) return
        streamJob = scope.launch { stream() }
    }

    fun stop() {
        streamJob?.cancel()
        streamJob = null
        _ui.update { it.copy(live = false) }
    }

    fun clearProblem() = _ui.update { it.copy(problem = null) }

    suspend fun pair(invite: PairingInvite): Boolean {
        _ui.update { it.copy(pairing = true, problem = null) }
        return try {
            val outcome = CompanionClient.pair(invite, deviceName(), Network.http)
            liveHooks?.leavingComputer()
            vault.save(outcome.connection, outcome.token)
            _ui.value = SessionUi(connection = outcome.connection)
            routeIndex = 0
            client = buildClient()
            start()
            true
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            _ui.update { it.copy(pairing = false, problem = error.message ?: "No se pudo emparejar.") }
            false
        }
    }

    fun forget() {
        liveHooks?.leavingComputer()
        val previous = client
        stop()
        client = null
        vault.clear()
        _ui.value = SessionUi()
        scope.launch { runCatching { previous?.logout() } }
    }

    fun send(chat: ChatRef, text: String) = act {
        when (chat) {
            is ChatRef.BotChat -> { lastTalked = chat.bot.id; it.sendToBot(chat.bot.id, text, chat.threadId) }
            is ChatRef.RoomChat -> it.sendToRoom(chat.room.id, text)
        }
    }

    fun answer(threadId: String, card: OptionCard, choice: String) = act { client ->
        if (client.answer(threadId, card, choice) == "unavailable") {
            _ui.update { it.copy(problem = "Esa pregunta ya no está abierta.") }
        }
    }

    fun markRead(chat: ChatRef) = act {
        when (chat) {
            is ChatRef.BotChat -> if (chat.bot.unread) it.markRead(chat.bot.id, chat.threadId)
            is ChatRef.RoomChat -> if (chat.room.unread) it.markRoomRead(chat.room.id)
        }
    }

    fun loadOlder(threadId: String) = act { client ->
        val oldest = _ui.value.state.messages(threadId).firstOrNull()?.id ?: return@act
        val page = client.messages(threadId, before = oldest)
        _ui.update { it.copy(state = it.state.withPage(threadId, page, older = true)) }
    }

    /** The agent the person last talked to on this phone, or the first one. */
    suspend fun agentForVoice(): com.unelora.companion.core.Bot? {
        val client = client ?: return null
        val state = _ui.value.state.takeIf { it.hydrated } ?: runCatching { refreshFrom(client) }.getOrNull() ?: return null
        return lastTalked?.let(state::bot) ?: state.bots.firstOrNull { it.hidden != true }
    }
    private var lastTalked: String? = null

    suspend fun runWatchCommand(command: WatchCommand): WatchResult {
        val client = client ?: return WatchResult(command.id, WatchResult.FAILED)
        var state = _ui.value.state
        if (!state.hydrated || streamJob?.isActive != true) {
            state = runCatching { refreshFrom(client) }.getOrElse { return WatchResult(command.id, WatchResult.FAILED) }
        }
        if (command.kind == WatchCommand.REFRESH) return WatchResult(command.id, WatchResult.DONE)
        return WatchCommandRunner(client).run(command, state)
    }

    /**
     * After the watch spoke to a bot: wait for its settled reply (the same rule as hold to talk on the phone) and
     * return it made speakable, or null after [timeoutMs]. Polls while the phone app is closed and has no stream.
     */
    suspend fun awaitSpokenReply(botId: String, baseline: Set<String>, onProgress: suspend (String) -> Unit = {}): String? =
        awaitReply(botId, baseline, onProgress = onProgress)?.let { Walkie.speakable(it, limit = 400) }

    /** The bot's settled reply as it wrote it. */
    suspend fun awaitReply(botId: String, baseline: Set<String>, timeoutMs: Long = 5 * 60_000L, onProgress: suspend (String) -> Unit = {}): String? =
        kotlinx.coroutines.withTimeoutOrNull(timeoutMs) {
            var said: String? = null
            var saidAt = android.os.SystemClock.elapsedRealtime()
            while (true) {
                val client = client ?: return@withTimeoutOrNull null
                val state = if (streamJob?.isActive == true) _ui.value.state else runCatching { refreshFrom(client) }.getOrNull()
                val bot = state?.bot(botId)
                if (bot != null) {
                    val busy = bot.tasks?.firstOrNull { it.threadId == bot.threadId }?.isWorking ?: bot.working
                    val streaming = !state.streaming[bot.threadId].isNullOrEmpty()
                    if (!streaming) Walkie.settledReply(state.messages(bot.threadId), baseline, busy)?.let { return@withTimeoutOrNull it }
                    val now = android.os.SystemClock.elapsedRealtime()
                    if (busy && now - saidAt >= Walkie.PROGRESS_GAP_MS) Walkie.progress(state.messages(bot.threadId), baseline, said)?.let {
                        said = it
                        saidAt = now
                        onProgress(it)
                    }
                }
                delay(if (streamJob?.isActive == true) 1_000 else 4_000)
            }
            null
        }

    /** The ids already in a bot's main chat, so only what comes after a watch message is read back. */
    fun baseline(botId: String): Set<String> =
        _ui.value.state.bot(botId)?.let { bot -> _ui.value.state.messages(bot.threadId).mapTo(HashSet()) { it.id } }.orEmpty()

    private fun act(block: suspend (CompanionClient) -> Unit) {
        val client = client ?: return
        scope.launch {
            try {
                block(client)
            } catch (error: CancellationException) {
                throw error
            } catch (error: ApiException) {
                if (error.isUnauthorized) signedOut() else _ui.update { it.copy(problem = error.message) }
            } catch (error: Exception) {
                _ui.update { it.copy(problem = "No llegó a la computadora. Revisa la conexión e inténtalo otra vez.") }
            }
        }
    }

    private suspend fun refreshFrom(client: CompanionClient): CompanionState {
        val (fleet, extra) = client.hydrate()
        // A phone that connects mid-call asks once; the stream carries the changes. An older computer has no
        // Live calls and answers 404, which is the same as no call.
        val line = runCatching { client.liveCall() }.getOrNull()?.takeIf { it.isRunning }
        _ui.update { it.copy(state = it.state.hydrated(fleet, extra).copy(liveCall = line)) }
        return _ui.value.state
    }

    /**
     * Holds the event stream open, resuming from the last cursor. A resume that delivers nothing after its hello,
     * twice in a row, starts over without a cursor, as the iOS app does.
     */
    private suspend fun stream() {
        var attempt = 0
        var emptyResumes = 0
        while (currentCoroutineContext().isActive) {
            val client = client ?: return
            var delivered = false
            try {
                if (!_ui.value.state.hydrated) refreshFrom(client)
                val cursor = if (emptyResumes >= 2) null else _ui.value.state.cursor
                client.events(cursor).collect { frame ->
                    val hello = frame.frame as? Frame.Hello
                    _ui.update { it.copy(state = it.state.apply(frame), live = true, problem = null) }
                    if (hello != null) {
                        attempt = 0
                        if (!hello.resumed) refreshFrom(client)
                    } else {
                        delivered = true
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: ApiException) {
                if (error.isUnauthorized) return signedOut()
            } catch (_: Exception) {
                rotateRoute()
            }
            emptyResumes = if (delivered) 0 else emptyResumes + 1
            _ui.update { it.copy(live = false) }
            delay(min(30_000L, 1_000L shl min(attempt++, 5)))
        }
    }

    private fun signedOut() {
        liveHooks?.signedOut()
        stop()
        client = null
        vault.clear()
        _ui.value = SessionUi(problem = "La computadora cerró esta sesión. Empareja el teléfono otra vez.")
    }

    private fun rotateRoute() {
        val routes = _ui.value.connection?.routes.orEmpty()
        if (routes.size > 1) {
            routeIndex = (routeIndex + 1) % routes.size
            client = buildClient()
        }
    }

    private fun buildClient(): CompanionClient? {
        val connection = _ui.value.connection ?: return null
        val token = vault.token() ?: return null
        val routes = connection.routes.filter(RoutePolicy::allows)
        if (routes.isEmpty()) return null
        return CompanionClient(routes[routeIndex % routes.size], token, Network.http)
    }

    @OptIn(FlowPreview::class)
    private fun publishToWatch() {
        scope.launch {
            ui.map { WatchSnapshot.of(it.state.takeIf { state -> state.hydrated }, it.paired) }
                .distinctUntilChanged()
                .debounce(400)
                .collect { watchBridge.publish(it) }
        }
    }

    private fun deviceName(): String =
        listOf(Build.MANUFACTURER.replaceFirstChar { it.uppercase() }, Build.MODEL).distinct().joinToString(" ").take(60)
}
