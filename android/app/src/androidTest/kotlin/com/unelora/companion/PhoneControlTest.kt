package com.unelora.companion

import android.app.UiAutomation
import android.content.Intent
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.unelora.companion.core.PhoneOrders
import com.unelora.companion.phone.PhoneControlService
import com.unelora.companion.phone.PhoneOutcome
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Spoken orders against the device's own apps, through the real accessibility service. */
@RunWith(AndroidJUnit4::class)
class PhoneControlTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    // A default UiAutomation switches every accessibility service off.
    private val automation = instrumentation.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
    private val app get() = instrumentation.targetContext.applicationContext as UneloraApp

    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command)).use { it.readBytes().decodeToString().trim() }
    private fun waitFor(what: String, ready: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + 30_000
        while (!ready()) { assertTrue("waited for $what; the screen says:\n${PhoneControlService.current?.screenText(800)}", SystemClock.elapsedRealtime() < end); Thread.sleep(250) }
    }
    private fun sees(text: String) = waitFor(text) { text.lowercase() in PhoneControlService.current!!.screenText(4_000).lowercase() }
    private fun say(words: String, confirmed: Boolean = false): PhoneOutcome = runBlocking { withContext(Dispatchers.Main) { app.phoneHands.perform(checkNotNull(PhoneOrders.parse(words)) { words }, confirmed) } }
    private fun front() = shell("dumpsys activity activities").lineSequence().firstOrNull { "ResumedActivity" in it }.orEmpty()

    @Before fun switchOn() {
        shell("settings put secure enabled_accessibility_services ${app.packageName}/com.unelora.companion.phone.PhoneControlService")
        shell("settings put secure accessibility_enabled 1")
        waitFor("the service") { PhoneControlService.current != null }
        home()
    }

    private fun home() {
        say("ve al inicio")
        waitFor("home") { "launcher" in front().lowercase() }
        Thread.sleep(1_000)
    }

    @Test fun opensReadsScrollsTapsAndGoesBack() {
        assertEquals("Abrí Settings.", say("Abre Settings").said)
        sees("Network")
        assertTrue(say("lee la pantalla").said.contains("Network", ignoreCase = true))
        assertEquals("Bajé.", say("baja").said)
        assertEquals("Subí.", say("sube dos páginas").said.replace("No hay más para mover aquí.", "Subí."))
        say("toca Network")
        sees("Hotspot")
        say("atrás")
        sees("Network")
        assertEquals("No veo Cohete en la pantalla.", say("toca Cohete").said)
        home()
    }

    @Test fun asksBeforeItSendsOrDeletesAndNeverWritesInAPassword() {
        val sheet = Intent(instrumentation.targetContext, PhoneControlSheet::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        instrumentation.targetContext.startActivity(sheet)
        sees("Enviar")
        assertEquals("Toca primero dónde escribir.", say("escribe hola").said)
        say("toca Nombre")
        assertEquals("Escribí ¡Hola, Añá!. No lo envié.", say("escribe ¡Hola, Añá!").said)
        sees("¡Hola, Añá!")
        val asked = say("toca Enviar")
        assertEquals("¿Toco «Enviar»? Di sí para hacerlo.", asked.said)
        assertNotNull(asked.asks)
        assertEquals(0, PhoneControlSheet.sent)
        assertEquals("Toqué Enviar.", say("toca Enviar", confirmed = true).said)
        waitFor("the press") { PhoneControlSheet.sent == 1 }
        assertTrue("secreto" !in PhoneControlService.current!!.screenText(4_000))
    }

    @Test fun opensTheMapTheBrowserAndTheDialer() {
        for ((words, package_) in listOf("Llévame a Calle 8, Miami" to listOf("maps", "chrome", "browser"), "abre example.com" to listOf("chrome", "browser"), "llama al 305 555 0142" to listOf("dialer"))) {
            home()
            val said = say(words).said
            waitFor("$words -> $said; front ${front()}") { package_.any { it in front() } }
        }
    }

    @Test fun aLearntRequestIsRepeatedWithoutTheAgent() {
        for (leftOn in listOf("first page", "the page it ends on")) {
            app.phoneRecipes.learn("prepara la red", listOf("abre Settings", "toca Network"))
            app.phoneHands.journal.told(app.phoneHands.journal.pending())
            if (leftOn == "first page") shell("am force-stop com.android.settings")
            home()
            instrumentation.runOnMainSync { app.phoneVoice.heard(PhoneControlService.current!!, "Prepara la red") }
            waitFor("the note for the agents, left on $leftOn") { "Prepara la red" in app.phoneHands.journal.pending() }
            sees("Hotspot")
            assertNotNull(app.phoneRecipes.find("prepara la red"))
        }
        app.phoneRecipes.forget("prepara la red")
    }

    @Test fun aWholeSentenceGoesThroughTheVoiceButton() {
        instrumentation.runOnMainSync { app.phoneVoice.heard(PhoneControlService.current!!, "Oye, abre Settings por favor") }
        waitFor("Settings in front") { "settings" in front().lowercase() }
        val before = say("pon el volumen al 50").said
        assertTrue(before, "por ciento" in before)
    }
}
