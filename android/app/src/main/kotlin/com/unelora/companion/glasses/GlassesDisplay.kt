package com.unelora.companion.glasses

import com.meta.wearable.dat.core.Wearables
import com.meta.wearable.dat.core.selectors.AutoDeviceSelector
import com.meta.wearable.dat.core.session.DeviceSession
import com.meta.wearable.dat.core.session.DeviceSessionState
import com.meta.wearable.dat.display.Display
import com.meta.wearable.dat.display.addDisplay
import com.meta.wearable.dat.display.removeDisplay
import com.meta.wearable.dat.display.types.DisplayState
import com.meta.wearable.dat.display.views.ContentScope
import com.meta.wearable.dat.display.views.Direction
import com.meta.wearable.dat.display.views.FlexBoxBackground
import com.meta.wearable.dat.display.views.TextStyle
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

object GlassesDisplay {
    private const val TIMEOUT_MS = 12_000L

    suspend fun show(text: String): Boolean {
        if (text.isBlank()) return false
        val selector = AutoDeviceSelector(filter = { it.isDisplayCapable() })
        val ready = CompletableDeferred<DeviceSession?>()
        Wearables.createSession(selector)
            .onSuccess { ready.complete(it) }
            .onFailure { _, _ -> ready.complete(null) }
        val session = ready.await() ?: return false
        var display: Display? = null
        return try {
            session.start()
            val started = withTimeoutOrNull(TIMEOUT_MS) {
                session.state.first { it == DeviceSessionState.STARTED }
            } ?: return false

            val attached = CompletableDeferred<Display?>()
            session.addDisplay()
                .onSuccess { attached.complete(it) }
                .onFailure { _, _ -> attached.complete(null) }
            display = attached.await() ?: return false
            val shown = withTimeoutOrNull(TIMEOUT_MS) {
                display.state.first { it == DisplayState.STARTED }
            } ?: return false

            val sent = CompletableDeferred<Boolean>()
            display.sendContent { showReply(text) }
                .fold(
                    onSuccess = { sent.complete(true) },
                    onFailure = { _, _ -> sent.complete(false) },
                )
            val ok = sent.await()
            if (ok) delay(5000)
            ok
        } catch (_: Exception) {
            false
        } finally {
            runCatching { session.removeDisplay() }
            runCatching { session.stop() }
        }
    }

    private fun ContentScope.showReply(text: String) {
        flexBox(direction = Direction.COLUMN, background = FlexBoxBackground.CARD) {
            text(text, style = TextStyle.BODY)
        }
    }
}
