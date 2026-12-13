package com.unelora.companion

import android.util.Base64
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.unelora.companion.core.CompanionClient
import com.unelora.companion.core.RoutePolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.decodeCertificatePem
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The whole phone and tablet path against a real Unelora server (the isolated fake-engine fixture behind an HTTPS
 * proxy, see .github/workflows/android-emulator.yml): the refusal of an unencrypted address, pairing with a typed
 * address and code, the list of bots, a chat, an approval card answered by tap, and forgetting the computer.
 * Instrumentation arguments: serverUrl, pairCode, serverCert (base64 PEM), shots (a name for the screenshots).
 */
@RunWith(AndroidJUnit4::class)
class CompanionFlowTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    private val args = InstrumentationRegistry.getArguments()
    private val serverUrl: String? = args.getString("serverUrl")
    private val pairCode: String? = args.getString("pairCode")
    private val shots: String = args.getString("shots") ?: "device"

    @Before
    fun trustTheTestServer() {
        assumeTrue("needs the test server's arguments", serverUrl != null && pairCode != null)
        val pem = String(Base64.decode(args.getString("serverCert")!!, Base64.DEFAULT))
        val certificates = HandshakeCertificates.Builder()
            .addTrustedCertificate(pem.decodeCertificatePem())
            .addPlatformTrustedCertificates()
            .build()
        // The call button asks for the microphone; a system dialog is outside Compose, so grant it up front.
        InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
            InstrumentationRegistry.getInstrumentation().targetContext.packageName, android.Manifest.permission.RECORD_AUDIO,
        )
        Network.http = CompanionClient.defaultHttp.newBuilder()
            .sslSocketFactory(certificates.sslSocketFactory(), certificates.trustManager)
            .build()
    }

    @Test
    fun pairChatAnswerAndForget() {
        waitFor("Conecta con tu computadora")
        shot("1-emparejar")

        // An unencrypted LAN address is refused before anything is sent.
        type("Dirección (https:// o .ts.net)", "http://192.168.1.20:8799")
        type("Código", "123456")
        tap("Emparejar")
        waitFor(RoutePolicy.REFUSAL)
        shot("2-direccion-rechazada")
        tap("Entendido")

        type("Dirección (https:// o .ts.net)", serverUrl!!)
        type("Código", pairCode!!)
        tap("Emparejar")
        waitFor("Pesto", timeoutMs = 30_000, partOf = true)
        waitFor("Conectado", timeoutMs = 30_000)
        shot("3-lista-de-bots")

        compose.onAllNodesWithText("Pesto ·", substring = true).onFirst().performClick()
        val composer = hasSetTextAction() and hasText("Escribe a Pesto", substring = true)
        waitForNode(composer)
        compose.onNode(composer).performTextInput("PREGUNTA ¿publico la versión?")
        compose.onNodeWithContentDescriptionText("Enviar")
        // The protocol test ran against the same bot first, so the chat already holds an answered copy of this
        // question ("Respondiste: Publicar"). Only the new, open card shows the bare option.
        waitFor("Publicar", timeoutMs = 60_000)
        waitFor("¿Publico la versión?", partOf = true)
        shot("4-pregunta-del-bot")

        compose.onAllNodesWithText("Publicar").onFirst().performClick()
        waitUntilShown("the open card to turn into \"Respondiste: Publicar\"", 60_000) {
            compose.onAllNodesWithText("Publicar").fetchSemanticsNodes().isEmpty() && count("Respondiste: Publicar") > 0
        }
        shot("5-respondida")

        // A Live call, as far as an emulator can take it: the one-time notice, the WebRTC offer, the start request
        // and the computer's answer shown in the call bar. The test server has no voice key, so the call stops
        // with a notice the person can close; real audio needs a real phone.
        compose.onNodeWithContentDescriptionText("Llamar a Pesto")
        waitFor("Llamada en vivo")
        waitFor("envía tu voz a OpenAI", partOf = true)
        shot("5b-aviso-de-llamada")
        compose.onNodeWithText("Llamar").performClick()
        waitFor("Cerrar", timeoutMs = 45_000)
        shot("5c-llamada-detenida")
        compose.onNodeWithText("Cerrar").performClick()
        waitUntilShown("the call bar to close", 10_000) { count("Cerrar") == 0 }

        if (compose.onAllNodesWithText("Más").fetchSemanticsNodes().isEmpty()) {
            compose.onNode(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.ContentDescription, listOf("Volver"))).performClick()
        }
        waitFor("Más")
        compose.onNodeWithText("Más").performClick()
        compose.onNodeWithText("Olvidar esta computadora").performClick()
        waitFor("¿Olvidar esta computadora?")
        shot("6-olvidar")
        compose.onNodeWithText("Olvidar").performClick()
        waitFor("Conecta con tu computadora", timeoutMs = 15_000)
    }

    /**
     * The pair screen scrolls and shrinks for the keyboard, so a button can sit below the visible part after typing;
     * a tap there lands on nothing. Scroll it into view first.
     */
    private fun tap(text: String) {
        compose.onNodeWithText(text).performScrollTo().performClick()
    }

    private fun type(label: String, text: String) {
        val field = hasSetTextAction() and hasText(label)
        waitForNode(field)
        compose.onNode(field).performTextReplacement(text)
    }

    private fun count(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().size

    /** [partOf] matches text inside a longer line, like the bot row "Pesto · Main". */
    private fun waitFor(text: String, timeoutMs: Long = 10_000, partOf: Boolean = false) =
        waitUntilShown("\"$text\"", timeoutMs) { compose.onAllNodesWithText(text, substring = partOf).fetchSemanticsNodes().isNotEmpty() }

    private fun waitForNode(matcher: SemanticsMatcher, timeoutMs: Long = 10_000) =
        waitUntilShown(matcher.description, timeoutMs) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }

    /** Waits like waitUntil, and when time runs out says what the screen showed instead, with a screenshot. */
    private fun waitUntilShown(what: String, timeoutMs: Long, shown: () -> Boolean) {
        try {
            compose.waitUntil(timeoutMs, shown)
        } catch (timeout: ComposeTimeoutException) {
            runCatching { shot("fallo") }
            throw AssertionError("Waited ${timeoutMs / 1000} s for $what; the screen showed: ${screenText()}", timeout)
        }
    }

    private fun screenText(): String = runCatching {
        compose.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().flatMap { root ->
            generateSequence(listOf(root)) { level -> level.flatMap { it.children }.ifEmpty { null } }.flatten()
                .flatMap { node ->
                    node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
                        listOfNotNull(
                            node.config.getOrNull(SemanticsProperties.EditableText)?.text,
                            node.config.getOrNull(SemanticsProperties.ProgressBarRangeInfo)?.let { "[progreso]" },
                        )
                }
        }.filter { it.isNotBlank() }.joinToString(" | ")
    }.getOrElse { "(could not read it: ${it.message})" }

    private fun androidx.compose.ui.test.junit4.ComposeTestRule.onNodeWithContentDescriptionText(description: String) {
        onNode(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.ContentDescription, listOf(description)))
            .performClick()
    }

    /** A PNG of the whole screen in /data/local/tmp/unelora-shots, which the workflow pulls after the run. */
    private fun shot(name: String) {
        compose.waitForIdle()
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        val output = automation.executeShellCommand("screencap -p /data/local/tmp/unelora-shots/$shots-$name.png")
        android.os.ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
    }
}
