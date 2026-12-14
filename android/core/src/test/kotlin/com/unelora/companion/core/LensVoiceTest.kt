package com.unelora.companion.core

import org.junit.Assert.*
import org.junit.Test

class LensVoiceTest {
    @Test fun cameraRequests() {
        assertTrue(LensVoice.needsImage("¡Mira esto y dime cuánto cuesta!"))
        assertTrue(LensVoice.needsImage("Vuelve a mirar"))
        assertFalse(LensVoice.needsImage("No mires esto"))
        assertFalse(LensVoice.needsImage("¿Cómo funciona una cámara de fotos?"))
        assertFalse(LensVoice.needsImage("Mirador de la ciudad"))
    }
    @Test fun activation() {
        assertNull(LensVoice.request("Una foto", false))
        assertNull(LensVoice.request("U graba", false))
        assertEquals("", LensVoice.request("Une", false))
        assertEquals("foto", LensVoice.request("foto", true))
        assertEquals("graba", LensVoice.request("Une, graba", false))
        assertEquals("Detener video", LensVoice.control("Para de grabar."))
        assertEquals("Foto", LensVoice.control("¡Foto!"))
        assertNull(LensVoice.control("no grabes"))
        assertNull(LensVoice.control("¿cómo se graba?"))
    }
}
