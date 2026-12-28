package com.unelora.companion.phone

import com.unelora.companion.core.PhoneOrder
import com.unelora.companion.core.PilotElement
import com.unelora.companion.core.PilotPhone
import com.unelora.companion.core.PilotScreen
import com.unelora.companion.core.PilotStep

/** The pilot's view of the phone: Android's screenshot and named views, and the accessibility service's hands. */
class PhonePilotHands(private val service: PhoneControlService) : PilotPhone {
    private var last: PhoneControlService.Look? = null

    override suspend fun look(): PilotScreen? {
        val seen = service.look() ?: return null
        last = seen
        val elements = seen.items.mapIndexed { index, item -> PilotElement(index + 1, item.label.take(LABEL_CHARS), item.node.className?.toString()?.substringAfterLast('.').orEmpty()) }
        return PilotScreen(seen.jpegBase64, elements, seen.app)
    }

    override suspend fun act(step: PilotStep, screen: PilotScreen): String {
        val look = last ?: return "no veo la pantalla"
        return when (step) {
            is PilotStep.Tap -> look.items.getOrNull(step.n - 1)?.let { item -> if (service.press(item, step.hold)) "toqué «${item.label.take(LABEL_CHARS)}»" else "no pude tocar «${item.label.take(LABEL_CHARS)}»" }
                ?: "no hay elemento ${step.n} en esta pantalla"
            is PilotStep.TapAt -> if (service.pressAt(step.x / look.scale, step.y / look.scale, step.hold)) "toqué en ${step.x.toInt()},${step.y.toInt()}" else "no pude tocar ahí"
            is PilotStep.Type -> when (service.write(step.text)) { true -> "escribí «${step.text}»"; false -> "ese campo no acepta el texto"; null -> "no hay dónde escribir" }
            is PilotStep.Scroll -> { repeat(step.times) { service.scroll(step.down) }; if (step.down) "bajé" else "subí" }
            is PilotStep.Press -> when (step.key) {
                "back" -> service.go(PhoneOrder.Place.Back).let { "atrás" }
                "home" -> service.go(PhoneOrder.Place.Home).let { "inicio" }
                "recents", "apps" -> service.go(PhoneOrder.Place.Recents).let { "apps recientes" }
                "notifications" -> service.go(PhoneOrder.Place.Notifications).let { "notificaciones" }
                "enter", "return" -> if (service.enter()) "di Enter" else "Enter no hizo nada"
                else -> "esa tecla no existe en el teléfono"
            }
            else -> ""
        }
    }

    override fun personMoved() = false

    private companion object { const val LABEL_CHARS = 120 }
}
