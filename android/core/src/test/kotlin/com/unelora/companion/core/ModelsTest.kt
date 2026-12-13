package com.unelora.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelsTest {
    @Test fun decodesThePagedAndFullFleets() {
        for (name in listOf("bots-paged", "bots-full", "updates-fleet")) {
            val fleet = Fleet.decode(fixture(name))
            assertTrue("$name has bots", fleet.bots.isNotEmpty())
        }
    }

    @Test fun oneMalformedBotCostsOnlyItself() {
        val fleet = Fleet.decode("""{"bots":[{"id":"a","threadId":"t","name":"Ok"},{"name":"no id"}],"groups":[{"bogus":true}]}""")
        assertEquals(listOf("a"), fleet.bots.map { it.id })
        assertTrue(fleet.groups.isEmpty())
    }

    @Test fun decodesPairingAnswers() {
        val companion = WireJson.decodeFromString(PairResponse.serializer(), fixture("pair-response"))
        assertEquals("Ada Lovelace's computer", companion.serverName)
        val server = WireJson.decodeFromString(ServerPairResponse.serializer(), fixture("auth-pair-response"))
        assertEquals(listOf("client"), server.session.scopes)
        assertEquals("cab mini", server.environment.label)
    }

    @Test fun aThreadPageDecodes() {
        val page = WireJson.decodeFromString(ThreadPage.serializer(), fixture("thread-page"))
        assertTrue(page.messages.isNotEmpty())
    }

    @Test fun anOnboardingCardIsHistoryNotAnAsk() {
        val message = WireJson.decodeFromString(Message.serializer(), fixture("options-card"))
        assertFalse(message.card!!.isPending)
        assertTrue(message.card!!.tapOptions.isEmpty())
    }

    @Test fun permissionChoicesMapToAllowOrDeny() {
        val permission = OptionCard(options = listOf("Allow", "Deny"), requestId = "r", tool = "Bash")
        assertEquals("allow", permission.responseBehavior("Always allow"))
        assertEquals("deny", permission.responseBehavior(" deny "))
        assertEquals("deny", permission.responseBehavior("Skip"))
        assertEquals("answer", OptionCard(options = listOf("A"), requestId = "q").responseBehavior("A"))
    }

    @Test fun aReviewedSkillOrStructuredQuestionHasNoOneTapAnswer() {
        assertTrue(OptionCard(options = listOf("Allow"), requestId = "r", skillRequest = SkillRequest("abc")).tapOptions.isEmpty())
    }
}
