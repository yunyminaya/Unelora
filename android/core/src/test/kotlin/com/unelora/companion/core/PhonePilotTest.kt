package com.unelora.companion.core

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhonePilotTest {
    @Test fun readsEveryOrderTheModelWrites() {
        assertEquals(PilotStep.Tap(3), PilotLines.parse("click #3"))
        assertEquals(PilotStep.TapAt(120f, 300f), PilotLines.parse("click 120 300"))
        assertEquals(PilotStep.Tap(2, hold = true), PilotLines.parse("right #2"))
        assertEquals(PilotStep.Type("hola mundo"), PilotLines.parse("type \"hola mundo\""))
        assertEquals(PilotStep.Scroll(down = true, times = 2), PilotLines.parse("scroll down 2"))
        assertEquals(PilotStep.Press("back"), PilotLines.parse("press back"))
        assertEquals(PilotStep.Wait(1.5), PilotLines.parse("wait 1.5"))
        assertEquals(PilotStep.Say("voy"), PilotLines.parse("say \"voy\""))
        assertEquals(PilotStep.Done, PilotLines.parse("done"))
        assertTrue(PilotLines.parse("clik #3") is PilotStep.Rejected)
    }

    @Test fun splitsStreamedTextIntoWholeLines() {
        val split = PilotLines.Splitter()
        assertEquals(emptyList<String>(), split.push("click"))
        assertEquals(listOf("click #1"), split.push(" #1\ntype \"a"))
        assertEquals(listOf("type \"a\""), split.push("\"\n```\n\n"))
        assertEquals(listOf("done"), split.push("done") + split.end())
    }

    @Test fun enterInAChatAppAsksFirst() = runBlocking {
        val chat = object : PilotPhone {
            override suspend fun look() = PilotScreen("/9j/", emptyList(), "com.whatsapp")
            override suspend fun act(step: PilotStep, screen: PilotScreen) = "hecho"
            override fun personMoved() = false
        }
        assertEquals(PilotStatus.Ask, runPhonePilot("manda hola", null, chat, turns(listOf("press enter", "done")), {}).status)
    }

    private class FakePhone(val labels: List<String>, val moveAfter: Int = Int.MAX_VALUE) : PilotPhone {
        val did = mutableListOf<String>()
        override suspend fun look() = PilotScreen("/9j/", labels.mapIndexed { i, label -> PilotElement(i + 1, label, "Button") }, "WhatsApp")
        override suspend fun act(step: PilotStep, screen: PilotScreen): String { did += step.toString(); return "hecho" }
        override fun personMoved() = did.size >= moveAfter
    }

    private fun turns(vararg lines: List<String>): PilotPlanner {
        var turn = 0
        return { _, onLine -> for (line in lines[minOf(turn, lines.size - 1)]) if (!onLine(line)) break; turn++ }
    }

    @Test fun actsAsTheLinesArriveAndSaysWhatItSaid() = runBlocking {
        val phone = FakePhone(listOf("Chats", "Nuevo"))
        val said = mutableListOf<String>()
        val out = runPhonePilot("abre un chat nuevo", null, phone, turns(listOf("say \"voy\"", "click #2", "done")), { said += it })
        assertEquals(PilotStatus.Done, out.status)
        assertEquals(listOf("voy"), said)
        assertEquals(1, phone.did.size)
    }

    @Test fun asksBeforeSendingAndGoesOnceConfirmed() = runBlocking {
        val asked = runPhonePilot("manda hola", null, FakePhone(listOf("Enviar")), turns(listOf("click #1", "done")), {})
        assertEquals(PilotStatus.Ask, asked.status)
        assertEquals("click #1", asked.ask)
        val phone = FakePhone(listOf("Enviar"))
        assertEquals(PilotStatus.Done, runPhonePilot("manda hola", "click #1", phone, turns(listOf("click #1", "done")), {}).status)
        assertEquals(1, phone.did.size)
    }

    @Test fun stopsWhenThePersonTouchesTheScreenAndAtTheLimit() = runBlocking {
        val touched = FakePhone(listOf("A"), moveAfter = 1)
        assertEquals(PilotStatus.Paused, runPhonePilot("x", null, touched, turns(listOf("click #1", "click #1", "done")), {}).status)
        assertEquals(1, touched.did.size)
        val busy = FakePhone(listOf("A"))
        assertEquals(PilotStatus.Limit, runPhonePilot("x", null, busy, turns(List(201) { "click #1" }), {}).status)
        assertEquals(200, busy.did.size)
    }

    @Test fun aRejectedLineDropsTheRestAndTheNextTurnHearsWhy() = runBlocking {
        val heard = mutableListOf<List<String>>()
        var turn = 0
        val planner: PilotPlanner = { pilotTurn, onLine -> heard += pilotTurn.history; for (line in if (turn++ == 0) listOf("clik #1", "click #1") else listOf("done")) if (!onLine(line)) break }
        val phone = FakePhone(listOf("A"))
        assertEquals(PilotStatus.Done, runPhonePilot("x", null, phone, planner, {}).status)
        assertEquals(0, phone.did.size)
        assertTrue(heard[1].joinToString().contains("clik"))
    }
}
