package com.unelora.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneJournalTest {
    @Test fun keepsWhatWasDoneUntilAnAgentHearsIt() {
        var kept = ""
        val journal = PhoneJournal({ kept }, { kept = it })
        assertEquals("", journal.pending())
        journal.add(PhoneOrder.OpenApp("youtube"), "Abrí YouTube.", "15:01")
        journal.add(PhoneOrder.ReadScreen, "Saldo: 500", "15:02")
        val note = journal.pending()
        assertEquals(PhoneJournal.OPENING + "15:01: Abrí YouTube.", note)
        journal.add(PhoneOrder.Route("casa"), "Abrí la ruta a casa.", "15:03")
        journal.told(note)
        assertEquals(PhoneJournal.OPENING + "15:03: Abrí la ruta a casa.", journal.pending())
        repeat(50) { journal.add(PhoneOrder.Scroll(true), "Bajé.", "16:$it") }
        assertTrue(kept.lines().size == PhoneJournal.LIMIT)
    }
}
