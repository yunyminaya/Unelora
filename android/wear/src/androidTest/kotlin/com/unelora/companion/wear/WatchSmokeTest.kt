package com.unelora.companion.wear

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The watch on its own: an emulator has no paired phone, so the app must open, stay up and say where to go. Talking
 * to the phone through the Wearable Data Layer needs a real phone and watch paired with the Wear OS app.
 */
@RunWith(AndroidJUnit4::class)
class WatchSmokeTest {
    @get:Rule
    val compose = createAndroidComposeRule<WatchActivity>()

    @Test
    fun opensAndPointsToThePhone() {
        compose.waitUntil(15_000) {
            listOf("Abre Unelora en el teléfono.", "El teléfono no está cerca.").any {
                compose.onAllNodesWithText(it).fetchSemanticsNodes().isNotEmpty()
            }
        }
        compose.waitForIdle()
        Thread.sleep(3_000) // the quiet refresh to the phone runs and fails; the screen must not crash after it
        compose.onAllNodesWithText("Abre Unelora en el teléfono.").fetchSemanticsNodes().let { check(it.isNotEmpty()) }
        val output = InstrumentationRegistry.getInstrumentation().uiAutomation
            .executeShellCommand("screencap -p /data/local/tmp/unelora-shots/reloj-1-sin-telefono.png")
        android.os.ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
    }
}
