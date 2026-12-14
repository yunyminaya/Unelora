package com.unelora.companion

import android.content.Intent
import com.unelora.companion.glasses.GlassesDisplay
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.mutableStateOf
import com.unelora.companion.ui.UneloraRoot

class MainActivity : ComponentActivity() {
    private val incomingLink = mutableStateOf<String?>(null)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        incomingLink.value = intent?.dataString
        val session = (application as UneloraApp).session
        setContent {
            UneloraRoot(session, incomingLink.value, onLinkUsed = { incomingLink.value = null })
        }
    }

    override fun onStart() {
        super.onStart()
        GlassesDisplay.attach(this)
    }

    override fun onStop() {
        GlassesDisplay.detach(this)
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let { incomingLink.value = it }
    }
}
