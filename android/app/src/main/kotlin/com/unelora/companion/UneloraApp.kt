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

    lateinit var phoneHands: com.unelora.companion.phone.PhoneHands
        private set
    lateinit var phoneRecipes: com.unelora.companion.core.PhoneRecipes
        private set
    lateinit var phoneVoice: com.unelora.companion.phone.PhoneVoice
        private set

    override fun onCreate() {
        super.onCreate()
        session = Session(this, scope, Vault(this), WatchBridge(this))
        liveCalls = com.unelora.companion.live.LiveCallController(this, scope, session)
        val prefs = getSharedPreferences("companion.prefs", MODE_PRIVATE)
        phoneHands = com.unelora.companion.phone.PhoneHands(this, com.unelora.companion.core.PhoneJournal({ prefs.getString("phone.journal", "").orEmpty() }, { prefs.edit().putString("phone.journal", it).apply() }))
        phoneRecipes = com.unelora.companion.core.PhoneRecipes({ prefs.getString("phone.recipes", "").orEmpty() }, { prefs.edit().putString("phone.recipes", it).apply() })
        phoneVoice = com.unelora.companion.phone.PhoneVoice(this, scope, session, phoneHands, phoneRecipes)
        walkie = com.unelora.companion.live.WalkieController(this, scope, session, phoneHands)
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
