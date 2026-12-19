package com.unelora.companion.core

import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer

/** The steps an agent used for a request, so the same request is done again with no AI. */
class PhoneRecipes(private val load: () -> String, private val save: (String) -> Unit) {
    private val shape = MapSerializer(String.serializer(), ListSerializer(String.serializer()))
    private fun all(): Map<String, List<String>> = runCatching { WireJson.decodeFromString(shape, load()) }.getOrDefault(emptyMap())

    fun find(request: String): List<String>? = all()[PhoneOrders.bare(request)]

    @Synchronized fun learn(request: String, steps: List<String>) {
        if (!repeatable(request) || steps.isEmpty() || steps.size > MAX_STEPS) return
        val kept = all() - PhoneOrders.bare(request) + (PhoneOrders.bare(request) to steps)
        save(WireJson.encodeToString(shape, kept.entries.toList().takeLast(MAX_RECIPES).associate { it.key to it.value }))
    }

    @Synchronized fun forget(request: String) = save(WireJson.encodeToString(shape, all() - PhoneOrders.bare(request)))

    companion object {
        const val MAX_STEPS = 24
        const val MAX_RECIPES = 200
        /** A question needs an answer, and these words mean something else each time, so both are always for the agent. */
        private val ASKS = Regex("\\b(?:que|cual|cuales|cuanto|cuanta|cuantos|cuantas|quien|como|cuando|donde|dime|lee|leeme|resume|explica|busca la mejor|compara|hoy|ayer|manana|ultimo|ultima|ultimos|ultimas|nuevo|nueva|nuevos|nuevas|mas barato|mas barata|mejor|responde|contesta|what|which|who|how|when|where|tell|read|summarize|latest|last|today|tomorrow|yesterday|new|best|cheapest|reply|answer)\\b")
        fun repeatable(request: String): Boolean = '?' !in request && !ASKS.containsMatchIn(PhoneOrders.bare(request))
    }
}
