package com.unelora.companion.phone

import android.accessibilityservice.AccessibilityButtonController
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.unelora.companion.UneloraApp
import com.unelora.companion.core.PhoneOrder
import com.unelora.companion.core.PhoneOrders
import kotlinx.coroutines.suspendCancellableCoroutine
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

    private class Seen(val label: String, val node: AccessibilityNodeInfo, val bounds: Rect)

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
        @Volatile var current: PhoneControlService? = null
            private set
    }
}
