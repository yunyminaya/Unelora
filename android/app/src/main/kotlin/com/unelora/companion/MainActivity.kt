package com.unelora.companion

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.mutableStateOf
import com.meta.wearable.dat.core.Wearables
import com.unelora.companion.ui.UneloraRoot

class MainActivity : ComponentActivity() {
    private val incomingLink = mutableStateOf<String?>(null)
    private val mwdatPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        if (result.values.all { it }) Wearables.initialize(this)
    }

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
        val permissions = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(Manifest.permission.BLUETOOTH)
        }
        mwdatPermissions.launch(permissions)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let { incomingLink.value = it }
    }
}
