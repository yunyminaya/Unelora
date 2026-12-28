package com.unelora.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneRecipesTest {
    private var kept = ""
    private val recipes = PhoneRecipes({ kept }, { kept = it })

    @Test fun theSameRequestIsDoneWithoutTheAgentTheSecondTime() {
        val steps = listOf("abre YouTube", "toca Buscar", "escribe Celia Cruz")
        assertNull(recipes.find("Pon videos de Celia Cruz"))
        recipes.learn("Pon videos de Celia Cruz", steps)
        assertEquals(steps, recipes.find("pon videos de celia cruz."))
        assertNull(recipes.find("pon videos de Willy Chirino"))
        recipes.forget("Pon videos de Celia Cruz")
        assertNull(recipes.find("Pon videos de Celia Cruz"))
    }

    @Test fun whatNeedsAnAnswerIsAlwaysForTheAgent() {
        for (request in listOf("¿Qué dice mi correo?", "dime el saldo", "abre el último mensaje", "compra el más barato")) {
            recipes.learn(request, listOf("abre Gmail"))
            assertNull(request, recipes.find(request))
        }
        recipes.learn("pon música", emptyList())
        assertNull(recipes.find("pon música"))
    }
}
