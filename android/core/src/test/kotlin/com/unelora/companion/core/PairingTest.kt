package com.unelora.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class PairingTest {
    private val token = "omb_pair_" + "b".repeat(43)

    private fun endpoints(json: String): String = Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray())

    @Test fun onlyHttpsAndTailnetRoutesAreAllowed() {
        assertTrue(RoutePolicy.allows("https://omb.example.com"))
        assertTrue(RoutePolicy.allows("http://mac-mini.tail1234.ts.net:8799"))
        assertFalse(RoutePolicy.allows("http://192.168.1.20:8799"))
        assertFalse(RoutePolicy.allows("http://mac-mini.local:8810"))
        assertFalse(RoutePolicy.allows("http://100.101.102.103:8799"))
        assertFalse(RoutePolicy.allows("https://user:pw@omb.example.com"))
        assertFalse(RoutePolicy.allows("ftp://omb.example.com"))
    }

    @Test fun anAppLinkKeepsOnlyItsProtectedRoutesBestFirst() {
        val encoded = endpoints("""[{"url":"http://192.168.1.20:8810","kind":"lan","priority":0},{"url":"https://abc.unelora.app/","kind":"hosted","priority":1}]""")
        val invite = PairingInvite.parse("unelora://pair?address=192.168.1.20&port=8810&token=$token&name=Miguel%27s+computer&endpoints=$encoded")!!
        assertEquals(listOf("https://abc.unelora.app"), invite.routes)
        assertEquals(listOf("http://192.168.1.20:8810"), invite.refused)
        assertEquals("Miguel's computer", invite.name)
        assertEquals(PairingKind.CompanionCredential, invite.kind)
        assertEquals(token, invite.credential)
    }

    @Test fun aHomeNetworkOnlyInviteHasNoRouteToTry() {
        val invite = PairingInvite.parse("unelora://pair?address=192.168.1.20&port=8810&code=123456")!!
        assertTrue(invite.routes.isEmpty())
        assertEquals("123456", invite.credential)
    }

    @Test fun aServerLinkPairsWithItsCode() {
        val invite = PairingInvite.parse("https://omb.example.com/pair#code=abcd-efgh-jkmn")!!
        assertEquals(listOf("https://omb.example.com"), invite.routes)
        assertEquals("ABCDEFGHJKMN", invite.credential)
        assertEquals(PairingKind.ServerCode, invite.kind)
    }

    @Test fun aProxyPathIsKept() {
        assertEquals(listOf("https://proxy.example.test/omb"),
            PairingInvite.parse("https://proxy.example.test/omb/pair#code=ABCDEFGHJKMN")!!.routes)
    }

    @Test fun malformedLinksAreRejected() {
        assertNull(PairingInvite.parse("unelora://pair?address=x&token=omb_pair_short"))
        assertNull(PairingInvite.parse("unelora://pair?address=x&code=12345"))
        assertNull(PairingInvite.parse("https://omb.example.com/pair#code=TOOSHORT"))
        assertNull(PairingInvite.parse("https://omb.example.com/pair?x=1#code=ABCDEFGHJKMN"))
        assertNull(PairingInvite.parse("unelora://pair?address=a&address=b&code=123456"))
    }

    @Test fun aTypedAddressDefaultsToHttps() {
        val invite = PairingInvite.manual("omb.example.com", "abcd efgh jkmn")!!
        assertEquals(listOf("https://omb.example.com"), invite.routes)
        assertEquals(PairingKind.ServerCode, invite.kind)
        assertTrue(PairingInvite.manual("http://192.168.1.4:8799", "123456")!!.routes.isEmpty())
    }
}
