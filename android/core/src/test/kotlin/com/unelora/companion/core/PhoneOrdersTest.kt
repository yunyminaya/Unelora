package com.unelora.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneOrdersTest {
    private fun says(text: String, order: PhoneOrder?) = assertEquals(text, order, PhoneOrders.parse(text))

    @Test fun ordersInSpanishAndEnglish() {
        says("Abre YouTube", PhoneOrder.OpenApp("youtube"))
        says("Oye, abre la cámara por favor.", PhoneOrder.OpenApp("camara"))
        says("Abre amazon.com", PhoneOrder.OpenSite("https://amazon.com/"))
        says("ve a amazon punto com", PhoneOrder.OpenSite("https://amazon.com/"))
        says("Vuelve atrás", PhoneOrder.Go(PhoneOrder.Place.Back))
        says("ve al inicio", PhoneOrder.Go(PhoneOrder.Place.Home))
        says("Muéstrame las notificaciones", PhoneOrder.Go(PhoneOrder.Place.Notifications))
        says("baja un poco", PhoneOrder.Scroll(true))
        says("baja dos páginas", PhoneOrder.Scroll(true, 2))
        says("Sube", PhoneOrder.Scroll(false))
        says("sube el volumen", PhoneOrder.Volume(by = 1))
        says("pon el volumen al 40 %", PhoneOrder.Volume(to = 40))
        says("Toca Iniciar sesión", PhoneOrder.Tap("Iniciar sesión"))
        says("haz clic en el botón Siguiente", PhoneOrder.Tap("Siguiente"))
        says("mantén presionado el botón Cámara", PhoneOrder.Tap("Cámara", hold = true))
        says("Escribe ¡Hola, Añá!", PhoneOrder.Type("¡Hola, Añá!"))
        says("¿Qué dice la pantalla?", PhoneOrder.ReadScreen)
        says("pausa la música", PhoneOrder.Media(PhoneOrder.MediaKey.Pause))
        says("prende la linterna", PhoneOrder.Torch(true))
        says("pon un temporizador de cinco minutos", PhoneOrder.Timer(300))
        says("pon una alarma a las 7 y media de la mañana", PhoneOrder.Alarm(7, 30))
        says("pon una alarma a las 7:15 de la noche", PhoneOrder.Alarm(19, 15))
        says("set an alarm for 12 am", PhoneOrder.Alarm(0, 0))
        says("Open Settings", PhoneOrder.OpenApp("settings"))
    }

    @Test fun moreThanOneStepOrNoneIsForTheAgent() {
        for (text in listOf("Abre Amazon y busca zapatos", "toca aquí", "¿cómo va la tienda?", "haz un resumen", "pon el volumen al 400", "pon una alarma a las 30", "abre", "toca Guardar y luego cierra")) says(text, null)
    }

    @Test fun onlyOrdersThatNameThePhoneAreTakenFromAChat() {
        assertEquals(PhoneOrder.OpenApp("youtube"), PhoneOrders.named("Abre YouTube en el teléfono"))
        assertEquals(PhoneOrder.Scroll(true), PhoneOrders.named("baja en la tablet"))
        assertEquals(PhoneOrder.Type("Hola"), PhoneOrders.named("escribe Hola en mi celular"))
        assertNull(PhoneOrders.named("Abre Safari"))
        assertNull(PhoneOrders.named("Abre Safari en la Mac"))
        assertNull(PhoneOrders.named("¿qué piensas del teléfono?"))
    }

    @Test fun whatSendsPaysOrDeletesNeedsJudgment() {
        for (label in listOf("Enviar", "Pagar ahora", "Eliminar", "Delete account", "Aceptar", "Llamar")) assertTrue(label, PhoneOrders.needsJudgment(label))
        for (label in listOf("Siguiente", "Buscar", "Ajustes", "Wi-Fi")) assertFalse(label, PhoneOrders.needsJudgment(label))
    }

    @Test fun mapsCallsAndMessages() {
        says("Llévame a Calle 8, Miami", PhoneOrder.Route("Calle 8, Miami"))
        says("¿Cómo llego al aeropuerto?", PhoneOrder.Route("aeropuerto"))
        says("Llévame al parque caminando", PhoneOrder.Route("parque", PhoneOrder.Travel.Foot))
        says("cómo llego a la playa en bicicleta", PhoneOrder.Route("la playa", PhoneOrder.Travel.Bike))
        says("¿Dónde hay una gasolinera cerca?", PhoneOrder.FindOnMap("gasolinera"))
        says("¿Dónde estoy?", PhoneOrder.WhereAmI)
        says("Busca farmacia en el mapa", PhoneOrder.FindOnMap("farmacia"))
        says("busca zapatos rojos en Google", PhoneOrder.Search("zapatos rojos"))
        says("Llama a Ana Pérez", PhoneOrder.Call("Ana Pérez"))
        says("Mándale un mensaje a Ana: ya voy, espérame", PhoneOrder.Message("Ana", "ya voy, espérame"))
        says("escribe un mensaje a Ana que diga hola", PhoneOrder.Message("Ana", "hola"))
        says("busca zapatos", null)
        assertEquals(PhoneOrder.Route("casa"), PhoneOrders.named("Llévame a casa en el teléfono"))
    }

    @Test fun anAgentUsesTheSameWordsInItsAnswer() {
        val answer = "Voy a verlo.\n[teléfono: abre YouTube]\n[Telefono: lee la pantalla]\n`[teléfono: atrás]`\n[teléfono: haz magia]"
        assertEquals(listOf(PhoneOrder.OpenApp("youtube"), PhoneOrder.ReadScreen), PhoneOrders.inAnswer(answer))
        assertEquals("Voy a verlo.", PhoneOrders.withoutOrders("Voy a verlo.\n[teléfono: abre YouTube]"))
        val taught = PhoneOrders.MANNERS.substringAfter("Órdenes: ").substringBefore(". Después").split("; ").filter { "«" !in it }
        for (order in taught) assertTrue(order, PhoneOrders.parse(order) != null)
        assertTrue(PhoneOrders.confirms("Sí, tócalo"))
        assertFalse(PhoneOrders.confirms("sí, pero espera"))
    }

    @Test fun picksTheNamedEntry() {
        fun pick(name: String) = PhoneOrders.pick(name, listOf("YouTube", "YouTube Music", "Google Maps", "Cámara")) { it }
        assertEquals(listOf("YouTube"), pick("youtube"))
        assertEquals(listOf("Cámara"), pick("camara"))
        assertEquals(listOf("Google Maps"), pick("maps"))
        assertEquals(emptyList<String>(), pick("netflix"))
    }
}
