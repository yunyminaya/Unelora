// The planner loop follows Freefall's brain loop (src/freefall/brain/loop.py): each complete line runs while the model is
// still writing, a rejected line drops the rest of its turn, and the next turn looks at the screen after the last action.
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
package com.unelora.companion.core

import kotlinx.coroutines.delay

sealed interface PilotStep {
    data class Tap(val n: Int, val hold: Boolean = false) : PilotStep
    data class TapAt(val x: Float, val y: Float, val hold: Boolean = false) : PilotStep
    data class Type(val text: String) : PilotStep
    data class Scroll(val down: Boolean, val times: Int = 1) : PilotStep
    data class Press(val key: String) : PilotStep
    data class Wait(val seconds: Double) : PilotStep
    data class Say(val text: String) : PilotStep
    data object Done : PilotStep
    data class Rejected(val raw: String, val reason: String) : PilotStep
}

object PilotLines {
    private val QUOTED = Regex("^\"(.*)\"$")
    private val TAPS = mapOf("click" to false, "tap" to false, "double" to false, "right" to true, "hold" to true, "longpress" to true)

    /** One line the model wrote, as the step the phone takes; anything else is rejected with why. */
    fun parse(raw: String): PilotStep {
        val line = raw.trim()
        val verb = line.substringBefore(' ').lowercase()
        val rest = line.substringAfter(' ', "").trim()
        val words = rest.split(Regex("\\s+")).filter { it.isNotEmpty() }
        fun text() = QUOTED.find(rest)?.groupValues?.get(1) ?: rest
        return when (verb) {
            in TAPS -> {
                val hold = TAPS.getValue(verb)
                val n = words.singleOrNull()?.removePrefix("#")?.toIntOrNull()
                val x = words.getOrNull(0)?.toFloatOrNull()
                val y = words.getOrNull(1)?.toFloatOrNull()
                when {
                    words.singleOrNull()?.startsWith("#") == true && n != null -> PilotStep.Tap(n, hold)
                    words.size == 2 && x != null && y != null -> PilotStep.TapAt(x, y, hold)
                    else -> PilotStep.Rejected(raw, "use click #n or click x y")
                }
            }
            "type", "write" -> if (rest.isEmpty()) PilotStep.Rejected(raw, "type needs text") else PilotStep.Type(text())
            "scroll" -> when (words.firstOrNull()?.lowercase()) {
                "down" -> PilotStep.Scroll(true, words.getOrNull(1)?.toIntOrNull()?.coerceIn(1, 10) ?: 1)
                "up" -> PilotStep.Scroll(false, words.getOrNull(1)?.toIntOrNull()?.coerceIn(1, 10) ?: 1)
                else -> PilotStep.Rejected(raw, "scroll up or down")
            }
            "press", "key" -> if (words.size == 1) PilotStep.Press(words[0].lowercase()) else PilotStep.Rejected(raw, "press one key")
            "wait", "sleep" -> rest.toDoubleOrNull()?.let { PilotStep.Wait(it.coerceIn(0.0, 10.0)) } ?: PilotStep.Rejected(raw, "wait seconds")
            "say" -> if (rest.isEmpty()) PilotStep.Rejected(raw, "say needs text") else PilotStep.Say(text())
            "done", "finish" -> PilotStep.Done
            else -> PilotStep.Rejected(raw, "unknown verb $verb")
        }
    }

    /** Whole lines out of streamed text; blank lines and markdown fences are dropped. */
    class Splitter {
        private val held = StringBuilder()
        fun push(chunk: String): List<String> {
            held.append(chunk)
            val out = mutableListOf<String>()
            while (true) {
                val end = held.indexOf("\n")
                if (end < 0) break
                keep(held.substring(0, end), out)
                held.delete(0, end + 1)
            }
            return out
        }
        fun end(): List<String> = mutableListOf<String>().also { keep(held.toString(), it); held.clear() }
        private fun keep(line: String, out: MutableList<String>) { val clean = line.trim(); if (clean.isNotEmpty() && !clean.startsWith("```")) out += clean }
    }
}

data class PilotElement(val n: Int, val label: String, val role: String)
data class PilotScreen(val jpegBase64: String, val elements: List<PilotElement>, val app: String)
data class PilotTurn(val task: String, val screen: PilotScreen, val history: List<String>)

/** The phone under the pilot: what it shows now, how it carries out a step, and whether the person touched it. */
interface PilotPhone {
    suspend fun look(): PilotScreen?
    suspend fun act(step: PilotStep, screen: PilotScreen): String
    fun personMoved(): Boolean
}

/** Streams one turn's lines into `onLine`, which answers false once it wants no more. */
typealias PilotPlanner = suspend (PilotTurn, suspend (String) -> Boolean) -> Unit

enum class PilotStatus { Done, Ask, Paused, Limit, Failed }
data class PilotOutcome(val status: PilotStatus, val did: List<String>, val said: List<String>, val ask: String? = null)

private const val MAX_IDLE_TURNS = 3
private val SENDING_APPS = Regex("whatsapp|messag|mms|sms|telegram|signal|gmail|mail|outlook|instagram|facebook|orca|slack|discord", RegexOption.IGNORE_CASE)
private const val SETTLE_MS = 700L

/** Works on the phone until the model writes done, a step needs the person's yes, the person touches the screen, or a limit is hit. */
suspend fun runPhonePilot(
    task: String, confirmed: String?, phone: PilotPhone, plan: PilotPlanner, onSay: (String) -> Unit,
    maxActions: Int = 200, maxMs: Long = 120_000, now: () -> Long = System::currentTimeMillis,
): PilotOutcome {
    val started = now()
    val history = mutableListOf<String>()
    val did = mutableListOf<String>()
    val said = mutableListOf<String>()
    var actions = 0
    var idle = 0
    while (true) {
        if (now() - started > maxMs) return PilotOutcome(PilotStatus.Limit, did, said)
        val screen = phone.look() ?: return PilotOutcome(PilotStatus.Failed, did, said)
        var ran = 0
        var finished: PilotOutcome? = null
        plan(PilotTurn(task, screen, history.toList())) { line ->
            when (val step = PilotLines.parse(line)) {
                is PilotStep.Rejected -> { history += "rejected \"${step.raw}\": ${step.reason}"; false }
                PilotStep.Done -> { finished = PilotOutcome(PilotStatus.Done, did, said); false }
                else -> {
                    val label = (step as? PilotStep.Tap)?.let { tap -> screen.elements.firstOrNull { it.n == tap.n }?.label }
                    val sends = step is PilotStep.Press && step.key in setOf("enter", "return") && SENDING_APPS.containsMatchIn(screen.app)
                    when {
                        phone.personMoved() -> { finished = PilotOutcome(PilotStatus.Paused, did, said); false }
                        (sends || (label != null && PhoneOrders.needsJudgment(label))) && line.trim() != confirmed -> { finished = PilotOutcome(PilotStatus.Ask, did, said, line.trim()); false }
                        step !is PilotStep.Say && step !is PilotStep.Wait && actions >= maxActions -> { finished = PilotOutcome(PilotStatus.Limit, did, said); false }
                        else -> {
                            when (step) {
                                is PilotStep.Say -> { said += step.text; onSay(step.text) }
                                is PilotStep.Wait -> delay((step.seconds * 1000).toLong())
                                else -> { did += phone.act(step, screen); actions++ }
                            }
                            ran++
                            true
                        }
                    }
                }
            }
        }
        finished?.let { return it }
        idle = if (ran > 0) 0 else idle + 1
        if (idle >= MAX_IDLE_TURNS) return PilotOutcome(PilotStatus.Failed, did, said)
        if (did.isNotEmpty()) history += "done so far: ${did.takeLast(4).joinToString("; ")}"
        delay(SETTLE_MS)
    }
}
