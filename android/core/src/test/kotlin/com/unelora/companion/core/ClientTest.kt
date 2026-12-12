package com.unelora.companion.core

import kotlinx.coroutines.flow.take
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class ClientTest {
    private val server = MockWebServer()
    private lateinit var base: String
    private val anyRoute: (String) -> Boolean = { true }

    @Before fun start() { server.start(); base = server.url("/").toString().trimEnd('/') }
    @After fun stop() { server.shutdown() }

    private fun client(token: String? = "tok") = CompanionClient(base, token, CompanionClient.defaultHttp, anyRoute)

    @Test fun aClientRefusesACleartextHomeRoute() {
        try {
            CompanionClient("http://192.168.1.20:8799", "tok")
            fail("expected refusal")
        } catch (expected: IllegalArgumentException) {}
    }

    @Test fun sendsTheBearerAndTheThread() = runBlocking {
        server.enqueue(MockResponse().setBody("{}"))
        client().sendToBot("bot-1", "hola", "t-1")
        val request = server.takeRequest()
        assertEquals("/api/bots/bot-1/messages", request.path)
        assertEquals("Bearer tok", request.getHeader("Authorization"))
        assertEquals("""{"text":"hola","threadId":"t-1"}""", request.body.readUtf8())
    }

    @Test fun aQuestionAnswersWithItsTextAndAPermissionWithAllow() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"outcome":"answered"}"""))
        server.enqueue(MockResponse().setBody("""{"outcome":"unavailable"}"""))
        assertEquals("answered", client().answer("t", OptionCard(options = listOf("Go"), requestId = "q1"), "Go"))
        assertEquals("unavailable", client().answer("t", OptionCard(options = listOf("Allow"), requestId = "p1", tool = "Bash"), "Allow"))
        assertEquals("""{"requestId":"q1","behavior":"answer","message":"Go"}""", server.takeRequest().body.readUtf8())
        assertEquals("""{"requestId":"p1","behavior":"allow"}""", server.takeRequest().body.readUtf8())
    }

    @Test fun theServersOwnMessageSurfaces() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(401).setBody(fixture("unauthorized")))
        try {
            client().fleet()
            fail("expected 401")
        } catch (error: ApiException) {
            assertTrue(error.isUnauthorized)
        }
    }

    @Test fun theEventStreamYieldsFramesAndKeepsTheCursorQuery() = runBlocking {
        server.enqueue(MockResponse().setHeader("Content-Type", "text/event-stream")
            .setBody(": keepalive\n\ndata: {\"kind\":\"hello\",\"cursor\":\"s:1\",\"resumed\":true}\n\n\ndata: {\"kind\":\"config\",\"seq\":2}\n\n"))
        val frames = client().events("s:0").take(2).toList()
        assertEquals(Frame.Hello("s:1", true), frames[0].frame)
        assertEquals(Frame.Config, frames[1].frame)
        assertEquals("/api/events?screens=off&since=s%3A0", server.takeRequest().path)
    }

    @Test fun stoppingTheEventStreamIsACancellationNotAFailure() = runBlocking {
        // A hello, then keep-alive comments trickling in, so the stream is still open when the collector stops.
        fun openStream() = MockResponse().setHeader("Content-Type", "text/event-stream")
            .setBody("data: {\"kind\":\"hello\",\"cursor\":\"s:1\",\"resumed\":false}\n\n" + ":\n".repeat(5_000))
            .throttleBody(2, 50, java.util.concurrent.TimeUnit.MILLISECONDS)
        repeat(10) {
            server.enqueue(openStream())
            val first = kotlinx.coroutines.CompletableDeferred<Unit>()
            val failure = kotlinx.coroutines.CompletableDeferred<Throwable?>()
            val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Default +
                kotlinx.coroutines.CoroutineExceptionHandler { _, error -> failure.complete(error) })
            val job = scope.launch { client().events(null).collect { first.complete(Unit) } }
            kotlinx.coroutines.withTimeout(10_000) { first.await() }
            job.cancel()
            job.join()
            failure.complete(null)
            assertEquals(null, failure.await())
        }
    }

    @Test fun pairingProbesThenRedeemsTheCredential() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"app":"unelora"}"""))
        server.enqueue(MockResponse().setBody(fixture("pair-response")))
        val invite = PairingInvite(null, listOf(base), "omb_pair_" + "b".repeat(43), PairingKind.CompanionCredential)
        val outcome = CompanionClient.pair(invite, "Pixel Tablet", CompanionClient.defaultHttp, anyRoute)
        assertEquals("Ada Lovelace's computer", outcome.connection.name)
        assertEquals("omb_REDACTED", outcome.token)
        assertEquals("/api/health", server.takeRequest().path)
        val pair = server.takeRequest()
        assertEquals("/api/pair", pair.path)
        assertTrue(pair.body.readUtf8().contains("\"credential\":\"omb_pair_"))
    }

    @Test fun aServerCodePairsWithTheServer() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"app":"unelora"}"""))
        server.enqueue(MockResponse().setBody(fixture("auth-pair-response")))
        val invite = PairingInvite(null, listOf(base), "ABCDEFGHJKMN", PairingKind.ServerCode)
        val outcome = CompanionClient.pair(invite, "Pixel Tablet", CompanionClient.defaultHttp, anyRoute)
        assertTrue(outcome.connection.serverPaired)
        assertEquals("cab mini", outcome.connection.name)
        server.takeRequest()
        assertEquals("/api/auth/pair", server.takeRequest().path)
    }

    @Test fun pairingNeverDialsARefusedInvite() = runBlocking {
        val invite = PairingInvite.parse("unelora://pair?address=192.168.1.20&code=123456")!!
        try {
            CompanionClient.pair(invite, "Pixel")
            fail("expected refusal")
        } catch (error: ApiException) {
            assertTrue(error.message.contains("HTTPS"))
        }
        assertEquals(0, server.requestCount)
    }

    @Test fun theWatchAnswersThroughThePhone() = runBlocking {
        val state = CompanionState().hydrated(Fleet.decode(fixture("updates-fleet")))
        server.enqueue(MockResponse().setBody("""{"outcome":"answered"}"""))
        val runner = WatchCommandRunner(client())
        val done = runner.run(WatchCommand("c1", WatchCommand.ANSWER, requestId = "req-new", threadId = "t-ask-new", choice = "Ship it"), state)
        assertEquals(WatchResult("c1", WatchResult.DONE, 1, 1), done)
        assertEquals("/api/threads/t-ask-new/respond", server.takeRequest().path)
        val gone = runner.run(WatchCommand("c2", WatchCommand.ANSWER, requestId = "req-old-first", threadId = "t-ask-old", choice = "Yes"), state)
        assertEquals(WatchResult.GONE, gone.outcome)
        val notOffered = runner.run(WatchCommand("c3", WatchCommand.ANSWER, requestId = "req-new", threadId = "t-ask-new", choice = "rm -rf"), state)
        assertEquals(WatchResult.GONE, notOffered.outcome)
        assertEquals(1, server.requestCount)
    }

    @Test fun tellEveryoneReachesEachVisibleBot() = runBlocking {
        val state = CompanionState().hydrated(Fleet.decode(fixture("updates-fleet")))
        repeat(5) { server.enqueue(MockResponse().setBody("{}")) }
        val result = WatchCommandRunner(client()).run(WatchCommand("c", WatchCommand.SEND_ALL, text = "standup"), state)
        assertEquals(WatchResult("c", WatchResult.DONE, 5, 5), result)
    }

    @Test fun startsALiveCallAsAndroidAndReadsBothRefusals() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"call":{"callId":"c1","botId":"b1","threadId":"t1","client":"android","voice":"marin","startedAt":1,"status":"connecting"},"transport":{"type":"webrtc","sdp":"v=0 answer"}}"""))
        val start = client().startLiveCall("b1", "t1", "v=0 offer")
        assertEquals("v=0 answer", start.transport.sdp)
        assertEquals("c1", start.call.callId)
        val request = server.takeRequest()
        assertEquals("/api/live/session", request.path)
        assertEquals("""{"botId":"b1","sdp":"v=0 offer","client":"android","threadId":"t1"}""", request.body.readUtf8())

        server.enqueue(MockResponse().setResponseCode(409).setBody("""{"error":"Sin clave.","needsKey":true}"""))
        try { client().startLiveCall("b1", null, "o"); fail("expected needsKey") } catch (e: LiveCallStartException.NeedsKey) { assertEquals("Sin clave.", e.message) }
        server.enqueue(MockResponse().setResponseCode(409).setBody("""{"error":"Ocupado.","activeCall":{"callId":"c0","botId":"b2","threadId":"t9","client":"desktop","status":"live"}}"""))
        try { client().startLiveCall("b1", null, "o"); fail("expected busy") } catch (e: LiveCallStartException.Busy) { assertEquals("desktop", e.active.client) }
        server.enqueue(MockResponse().setResponseCode(409).setBody("""{"error":"El bot está ocupado."}"""))
        try { client().startLiveCall("b1", null, "o"); fail("expected api error") } catch (e: ApiException) { assertEquals(409, e.status) }
    }

    @Test fun endingACallTheComputerNoLongerRunsIsNotAnError() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"No call."}"""))
        assertEquals(null, client().endLiveCall("c1"))
        assertEquals("""{"callId":"c1"}""", server.takeRequest().body.readUtf8())
        server.enqueue(MockResponse().setBody("""{"call":{"callId":"c1","botId":"b1","threadId":"t1","status":"ending"}}"""))
        assertEquals(LiveCallStatus.Ending, client().endLiveCall("c1")?.status)
        server.enqueue(MockResponse().setBody("""{"call":null}"""))
        assertEquals(null, client().liveCall())
    }
}
