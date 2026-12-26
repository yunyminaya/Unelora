package com.unelora.companion.phone

import android.accessibilityservice.AccessibilityButtonController
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.unelora.companion.UneloraApp
import com.unelora.companion.core.PhoneOrder
import com.unelora.companion.core.PhoneOrders
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

/** The phone's hands. The person switches it on in Android's accessibility settings; nothing here runs until they speak. */
class PhoneControlService : AccessibilityService() {
    private val button = object : AccessibilityButtonController.AccessibilityButtonCallback() {
        override fun onClicked(controller: AccessibilityButtonController) = (application as UneloraApp).phoneVoice.toggle(this@PhoneControlService)
    }

    override fun onServiceConnected() {
        current = this
        accessibilityButtonController.registerAccessibilityButtonCallback(button)
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        accessibilityButtonController.unregisterAccessibilityButtonCallback(button)
        if (current === this) current = null
        return super.onUnbind(intent)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    /** Android keeps a copy of the window and drops it only on events this service does not ask for; `setServiceInfo` drops it too, before Android 13 has a call for it. */
    private fun screenNow(): AccessibilityNodeInfo? {
        if (Build.VERSION.SDK_INT >= 33) clearCache() else serviceInfo = serviceInfo
        return rootInActiveWindow
    }

    class Seen(val label: String, val node: AccessibilityNodeInfo, val bounds: Rect)

    /** What is on screen with a name, in reading order. Security: a password field is never read. */
    private fun seen(): List<Seen> {
        val found = mutableListOf<Seen>()
        fun visit(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 60 || found.size >= 400) return
            if (node.isVisibleToUser && !node.isPassword) {
                val label = (node.text?.takeIf { it.isNotBlank() } ?: node.contentDescription?.takeIf { it.isNotBlank() } ?: node.hintText)?.toString()?.trim()
                if (!label.isNullOrEmpty()) found += Seen(label, node, Rect().also(node::getBoundsInScreen))
            }
            for (index in 0 until node.childCount) visit(node.getChild(index), depth + 1)
        }
        visit(screenNow(), 0)
        return found
    }

    /** The screen as the pilot reads it: a JPEG at most 1280 px on its long side, its scale, and what on it has a name.
     * Null before Android 11, which gives this service no screenshot, and on a screen the app keeps secret (FLAG_SECURE). */
    class Look(val jpegBase64: String, val scale: Float, val items: List<Seen>, val app: String)

    suspend fun look(): Look? {
        if (Build.VERSION.SDK_INT < 30) return null
        val (jpeg, scale) = screenshot() ?: return null
        return Look(jpeg, scale, seen(), rootInActiveWindow?.packageName?.toString().orEmpty())
    }

    @androidx.annotation.RequiresApi(30)
    private suspend fun screenshot(): Pair<String, Float>? = suspendCancellableCoroutine { waiting ->
        takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
            override fun onSuccess(result: ScreenshotResult) {
                val shot = result.hardwareBuffer.use { buffer -> Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false) }
                if (shot == null) { if (waiting.isActive) waiting.resume(null); return }
                val scale = minOf(1f, PILOT_EDGE / maxOf(shot.width, shot.height))
                val small = if (scale < 1f) Bitmap.createScaledBitmap(shot, (shot.width * scale).toInt(), (shot.height * scale).toInt(), true) else shot
                val jpeg = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, PILOT_JPEG_QUALITY, it) }.toByteArray()
                if (waiting.isActive) waiting.resume(Base64.encodeToString(jpeg, Base64.NO_WRAP) to scale)
            }
            override fun onFailure(errorCode: Int) { if (waiting.isActive) waiting.resume(null) }
        })
    }

    suspend fun press(item: Seen, hold: Boolean): Boolean {
        val action = if (hold) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK
        return target(item.node, hold)?.performAction(action) == true || press(item.bounds.exactCenterX(), item.bounds.exactCenterY(), if (hold) 900L else 60L)
    }

    suspend fun pressAt(x: Float, y: Float, hold: Boolean): Boolean = press(x, y, if (hold) 900L else 60L)

    /** Enter in the focused field: what sends a search or a message, so the pilot asks before it on its own. */
    fun enter(): Boolean = Build.VERSION.SDK_INT >= 30 &&
        findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id) == true

    fun screenText(limit: Int): String = seen().map { it.label.replace(Regex("\\s+"), " ") }.distinct().joinToString("\n").take(limit)

    fun go(place: PhoneOrder.Place): Boolean = when (place) {
        PhoneOrder.Place.Back -> performGlobalAction(GLOBAL_ACTION_BACK)
        PhoneOrder.Place.Home -> performGlobalAction(GLOBAL_ACTION_HOME)
        PhoneOrder.Place.Recents -> performGlobalAction(GLOBAL_ACTION_RECENTS)
        PhoneOrder.Place.Notifications -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
        PhoneOrder.Place.QuickSettings -> performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
        PhoneOrder.Place.Lock -> Build.VERSION.SDK_INT >= 28 && performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
        PhoneOrder.Place.Screenshot -> Build.VERSION.SDK_INT >= 28 && performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT)
    }

    sealed interface TapResult {
        data class Done(val label: String) : TapResult
        data class Asks(val label: String) : TapResult
        data class Several(val count: Int) : TapResult
        data object Missing : TapResult
    }

    suspend fun tap(order: PhoneOrder.Tap, confirmed: Boolean): TapResult {
        val matches = PhoneOrders.pick(order.label, seen()) { it.label }.distinctBy { target(it.node) ?: it.bounds }
        val one = when (matches.size) { 0 -> return TapResult.Missing; 1 -> matches[0]; else -> return TapResult.Several(matches.size) }
        val label = one.label.take(80)
        if (!confirmed && PhoneOrders.needsJudgment(label)) return TapResult.Asks(label)
        val action = if (order.hold) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK
        val acted = target(one.node, order.hold)?.performAction(action) == true ||
            press(one.bounds.exactCenterX(), one.bounds.exactCenterY(), if (order.hold) 900L else 60L)
        return if (acted) TapResult.Done(label) else TapResult.Missing
    }

    private fun target(node: AccessibilityNodeInfo, hold: Boolean = false): AccessibilityNodeInfo? =
        generateSequence(node) { it.parent }.take(8).firstOrNull { if (hold) it.isLongClickable else it.isClickable }

    suspend fun scroll(down: Boolean): Boolean {
        val areas = mutableListOf<Pair<AccessibilityNodeInfo, Int>>()
        fun visit(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 60) return
            if (node.isScrollable && node.isVisibleToUser) Rect().also(node::getBoundsInScreen).let { areas += node to it.width() * it.height() }
            for (index in 0 until node.childCount) visit(node.getChild(index), depth + 1)
        }
        visit(screenNow(), 0)
        val action = if (down) AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN else AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP
        val plain = if (down) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
        val area = areas.filter { (node, _) -> node.actionList.any { it.id == action.id } }.maxByOrNull { it.second }?.first
        if (area?.performAction(action.id) == true) return true
        if (area == null && areas.maxByOrNull { it.second }?.first?.performAction(plain) == true) return true
        val screen = resources.displayMetrics
        val (from, to) = if (down) 0.7f to 0.3f else 0.3f to 0.7f
        return stroke(Path().apply { moveTo(screen.widthPixels / 2f, screen.heightPixels * from); lineTo(screen.widthPixels / 2f, screen.heightPixels * to) }, 300)
    }

    /** Null when no text field takes input; false when it is a password or refuses the text. */
    fun write(text: String?): Boolean? {
        screenNow()
        val field = findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable } ?: return null
        if (field.isPassword) return false
        val before = if (text == null || field.isShowingHintText) "" else field.text?.toString().orEmpty()
        val whole = if (text == null) "" else if (before.isEmpty() || before.last().isWhitespace()) before + text else "$before $text"
        return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, whole) })
    }

    private suspend fun press(x: Float, y: Float, millis: Long) = stroke(Path().apply { moveTo(x, y) }, millis)

    private suspend fun stroke(path: Path, millis: Long): Boolean = suspendCancellableCoroutine { waiting ->
        val gesture = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, millis)).build()
        val sent = dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(description: GestureDescription?) { if (waiting.isActive) waiting.resume(true) }
            override fun onCancelled(description: GestureDescription?) { if (waiting.isActive) waiting.resume(false) }
        }, null)
        if (!sent && waiting.isActive) waiting.resume(false)
    }

    companion object {
        private const val PILOT_EDGE = 1280f
        private const val PILOT_JPEG_QUALITY = 70
        @Volatile var current: PhoneControlService? = null
            private set
    }
}
