package com.unelora.companion

import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService
import com.unelora.companion.core.WatchWire
import kotlinx.coroutines.runBlocking

/** Wakes for a watch command even when the phone app is closed, runs it with the stored token and answers. */
class WatchListenerService : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        if (event.path != WatchWire.COMMAND_PATH) return
        val command = WatchWire.command(event.data) ?: return
        val app = application as UneloraApp
        // The listener runs on a background thread the Data Layer owns; blocking it keeps the process alive until the reply is sent.
        runBlocking {
            val result = app.session.runWatchCommand(command)
            app.session.watchBridge.reply(event.sourceNodeId, result)
        }
    }
}
