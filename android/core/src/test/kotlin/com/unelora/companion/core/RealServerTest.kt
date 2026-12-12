package com.unelora.companion.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Runs the phone's whole protocol against a real Unelora server: the isolated fake-engine fixture that
 * `scripts/control-omb.ts launch` starts (docs/verification/README.md). Skipped unless these are set:
 *
 * - UNELORA_TEST_URL   the fixture's loopback address
 * - UNELORA_TEST_CODE  a phone pairing code it minted (POST /api/auth/pairing with scopes ["client"])
 * - UNELORA_TEST_BOT   a bot on "Ask for approval" whose fake engine asks a question when a message says PREGUNTA
 *
 * The loopback address is plain HTTP, which the app itself never dials; only this test lifts the route rule.
 */
class RealServerTest {
    private val url = System.getenv("UNELORA_TEST_URL")
    private val code = System.getenv("UNELORA_TEST_CODE")
    private val botId = System.getenv("UNELORA_TEST_BOT")
    private val anyRoute: (String) -> Boolean = { true }

    @Test
    fun pairsChatsAnswersAndSignsOut() = runBlocking {
        assumeTrue("needs a running fixture", url != null && code != null && botId != null)
        val invite = PairingInvite(null, listOf(url!!), PairingInvite.normalizedServerCode(code!!)!!, PairingKind.ServerCode)
        val paired = CompanionClient.pair(invite, "Prueba Android", CompanionClient.defaultHttp, anyRoute)
        assertTrue(paired.connection.serverPaired)
        assertEquals(listOf("client"), paired.connection.scopes)

        val client = CompanionClient(url, paired.token, CompanionClient.defaultHttp, anyRoute)
        val (fleet, extra) = client.hydrate()
        val state = MutableStateFlow(CompanionState().hydrated(fleet, extra))
        val bot = state.value.bot(botId!!)!!
        assertEquals("Pesto", bot.name)

        val stream = launch { client.events(null).collect { frame -> state.value = state.value.apply(frame) } }
        try {
            withTimeout(10_000) { state.first { it.cursor != null } }

            client.sendToBot(bot.id, "PREGUNTA ¿publico la versión?")
            fun mine(ask: PendingAsk) = (ask.chat as? ChatRef.BotChat)?.bot?.id == bot.id
            val ask = withTimeout(60_000) {
                state.first { it.updates().needsYou.any(::mine) }
            }.updates().needsYou.first(::mine)
            assertEquals("¿Publico la versión?", ask.question)
            assertEquals(listOf("Publicar", "Esperar"), ask.card.options)

            assertEquals("answered", client.answer(ask.chat.threadId, ask.card, "Publicar"))
            withTimeout(60_000) {
                state.first { s -> s.updates().needsYou.none { it.requestId == ask.requestId } }
            }

            client.markRead(bot.id, null)
        } finally {
            stream.cancel()
        }

        client.logout()
        val refused = runCatching { client.fleet() }.exceptionOrNull()
        assertTrue("a signed-out token must be refused, got $refused", (refused as? ApiException)?.isUnauthorized == true)
    }
}
