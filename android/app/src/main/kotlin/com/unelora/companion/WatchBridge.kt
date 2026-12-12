package com.unelora.companion

import android.content.Context
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import com.unelora.companion.core.WatchResult
import com.unelora.companion.core.WatchSnapshot
import com.unelora.companion.core.WatchWire
import kotlinx.coroutines.tasks.await

/** Puts what the watch shows on the Wearable Data Layer. Nothing here carries the token or a transcript. */
class WatchBridge(context: Context) {
    private val data = Wearable.getDataClient(context)
    private val messages = Wearable.getMessageClient(context)

    suspend fun publish(snapshot: WatchSnapshot) {
        val request = PutDataMapRequest.create(WatchWire.SNAPSHOT_PATH).apply {
            dataMap.putByteArray(SNAPSHOT_KEY, WatchWire.encode(snapshot))
        }.asPutDataRequest().setUrgent()
        runCatching { data.putDataItem(request).await() }
    }

    suspend fun speak(nodeId: String, spoken: com.unelora.companion.core.WatchSpoken) {
        runCatching { messages.sendMessage(nodeId, WatchWire.SPOKEN_PATH, WatchWire.encode(spoken)).await() }
    }

    suspend fun reply(nodeId: String, result: WatchResult) {
        runCatching { messages.sendMessage(nodeId, WatchWire.RESULT_PATH, WatchWire.encode(result)).await() }
    }

    companion object {
        const val SNAPSHOT_KEY = "snapshot"
    }
}
