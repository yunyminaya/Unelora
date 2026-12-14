package com.unelora.companion.core

import java.text.Normalizer

object LensVoice {
    fun normalize(text: String) = Normalizer.normalize(text.lowercase(), Normalizer.Form.NFD)
        .replace(Regex("\\p{M}+"), "").replace(Regex("[^a-z0-9]+"), " ").trim()
    private val prefix = Regex("""(?i)^[\s¿¡]*(?:unelora|une)(?=$|[\s,.!?¿¡:;])[\s,.!?¿¡:;]*""")
    fun request(text: String, armed: Boolean): String? =
        if (prefix.containsMatchIn(text)) prefix.replaceFirst(text, "").trim() else if (armed) text else null
    fun needsImage(text: String): Boolean {
        val key = normalize(text)
        return listOf("mira", "vuelve a mirar", "que veo", "que ves", "dime que ves", "que estas viendo", "que hay delante", "fijate en", "lee el", "lee la", "traduce el letrero", "que estoy viendo", "que es esto", "lee esto", "que dice", "traduce esto",
            "analiza lo que veo", "que tengo delante", "identifica esto", "describe esto", "observa esto", "con los lentes", "con las gafas")
            .any { key == it || key.startsWith("$it ") }
    }

    fun control(text: String): String? = when (normalize(text)) {
        "graba", "graba video", "empieza a grabar" -> "Grabar video"
        "para", "para de grabar", "deten video", "deten la grabacion" -> "Detener video"
        "foto", "toma una foto", "saca una foto" -> "Foto"
        "graba audio" -> "Grabar audio"
        "deten el audio", "deten audio", "para audio" -> "Detener audio"
        "bateria", "estado de las gafas" -> "Batería"
        "sincroniza la hora" -> "Hora"
        "archivos" -> "Archivos"
        "version" -> "Versión"
        "volumen" -> "Volumen"
        "busca mis lentes" -> "Localizar"
        "estado de voz" -> "Estado de voz"
        "activa la voz de los lentes" -> "Activar voz"
        "desactiva la voz de los lentes" -> "Desactivar voz"
        "estado de deteccion de uso" -> "Estado de detección"
        "activa la deteccion de uso" -> "Activar detección"
        "desactiva la deteccion de uso" -> "Desactivar detección"
        else -> null
    }
}
