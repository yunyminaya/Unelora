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
    lateinit var liveCalls: com.unelora.companion.live.LiveCallController
        private set
    lateinit var walkie: com.unelora.companion.live.WalkieController
        private set

    override fun onCreate() {
        super.onCreate()
        session = Session(this, scope, Vault(this), WatchBridge(this))
        liveCalls = com.unelora.companion.live.LiveCallController(this, scope, session)
        walkie = com.unelora.companion.live.WalkieController(this, scope, session)
        // The live stream runs only while the app is on screen; the watch falls back to one-off REST calls.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = session.start()
            override fun onStop(owner: LifecycleOwner) {
                // A call does not run in the background, as on the iPhone: leaving hangs up and tells the computer.
                liveCalls.leaveForeground()
                walkie.cancel()
                session.stop()
            }
        })
    }
}
