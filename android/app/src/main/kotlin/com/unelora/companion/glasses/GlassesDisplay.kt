package com.unelora.companion.glasses

import android.app.Activity
import android.app.Presentation
import android.content.Context
import android.graphics.Color
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.TextView
import kotlinx.coroutines.flow.MutableStateFlow

object GlassesDisplay : DisplayManager.DisplayListener {
    private var host: Activity? = null
    private var panel: Presentation? = null
    private var label: TextView? = null
    private val handler = Handler(Looper.getMainLooper())
    private val menu = "UNELORA\n\nUne, foto   ·   Une, graba\nUne, mira esto   ·   Une, batería\nUne, modo traductor"
    val enabled = MutableStateFlow(false)
    val available = MutableStateFlow(false)
    private val reset = Runnable { label?.text = menu }

    fun attach(activity: Activity) {
        host = activity
        activity.getSystemService(DisplayManager::class.java).registerDisplayListener(this, handler)
        update()
    }

    fun detach(activity: Activity) {
        if (host !== activity) return
        activity.getSystemService(DisplayManager::class.java).unregisterDisplayListener(this)
        host = null
        update()
    }

    fun toggle() {
        enabled.value = !enabled.value
        if (!enabled.value) reset.run()
        update()
    }

    private fun update() {
        val activity = host
        val screen = activity?.getSystemService(DisplayManager::class.java)
            ?.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)?.singleOrNull()
        available.value = screen != null
        if (panel != null && panel?.display?.displayId != screen?.displayId) enabled.value = false
        if (screen != null && panel?.display?.displayId == screen.displayId && panel?.isShowing == true) return
        handler.removeCallbacks(reset)
        panel?.dismiss()
        panel = null
        label = null
        if (screen == null) return
        runCatching {
            val view = Presentation(activity, screen)
            label = TextView(view.context).apply {
                text = menu
                setTextColor(Color.WHITE)
                setBackgroundColor(Color.BLACK)
                gravity = Gravity.CENTER
                setPadding(20, 16, 20, 16)
                setAutoSizeTextTypeUniformWithConfiguration(10, 30, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
            }
            view.setContentView(requireNotNull(label))
            view.show()
            panel = view
        }.onFailure { enabled.value = false; label = null }
    }

    fun show(text: String) {
        if (!enabled.value || label == null) return
        label?.text = "UNELORA\n\n" + text.take(280)
        handler.removeCallbacks(reset)
        handler.postDelayed(reset, 10000)
    }

    override fun onDisplayAdded(id: Int) = update()
    override fun onDisplayRemoved(id: Int) = update()
    override fun onDisplayChanged(id: Int) = update()
}
