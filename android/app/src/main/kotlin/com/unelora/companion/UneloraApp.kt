package com.unelora.companion

import android.app.Application
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

class UneloraApp : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    lateinit var session: Session
        private set

    override fun onCreate() {
        super.onCreate()
        session = Session(this, scope, Vault(this), WatchBridge(this))
        // The live stream runs only while the app is on screen; the watch falls back to one-off REST calls.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = session.start()
            override fun onStop(owner: LifecycleOwner) = session.stop()
        })
    }
}
