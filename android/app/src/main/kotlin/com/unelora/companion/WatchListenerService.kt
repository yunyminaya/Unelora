package com.unelora.companion

import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService
import com.unelora.companion.core.PhoneOrders
import com.unelora.companion.core.WatchCommand
import com.unelora.companion.core.WatchResult
import com.unelora.companion.core.WatchSpoken
import com.unelora.companion.core.WatchWire
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

/** Wakes for a watch command even when the phone app is closed, runs it with the stored token and answers. */
class WatchListenerService : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        if (event.path != WatchWire.COMMAND_PATH) return
        val command = WatchWire.command(event.data) ?: return
        val app = application as UneloraApp
        // The listener runs on a background thread the Data Layer owns; blocking it keeps the process alive until the reply is sent.
        runBlocking {
            val order = command.text?.takeIf { command.kind == WatchCommand.SEND }?.let(PhoneOrders::named)
            if (order != null) {
                val said = withContext(Dispatchers.Main) { app.phoneHands.obey(order).said }
                app.session.watchBridge.reply(event.sourceNodeId, WatchResult(command.id, WatchResult.DONE, 1, 1))
                app.session.watchBridge.speak(event.sourceNodeId, WatchSpoken(command.id, "Teléfono", said))
                return@runBlocking
            }
            val speak = command.speak == true && command.kind == WatchCommand.SEND && command.agentId != null
            val baseline = if (speak) app.session.baseline(command.agentId!!) else emptySet()
            val result = app.session.runWatchCommand(command)
            app.session.watchBridge.reply(event.sourceNodeId, result)
            if (speak && result.outcome == WatchResult.DONE) {
                // Still on the listener's thread, so the process stays up until the reply is read back or times out.
                fun agent() = app.session.ui.value.state.bot(command.agentId!!)?.name.orEmpty()
                val text = app.session.awaitSpokenReply(command.agentId!!, baseline) { app.session.watchBridge.speak(event.sourceNodeId, WatchSpoken(command.id, agent(), it)) }
                if (text != null) app.session.watchBridge.speak(event.sourceNodeId, WatchSpoken(command.id, agent(), text))
            }
        }
    }
}
