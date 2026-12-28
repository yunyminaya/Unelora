package com.unelora.companion.phone

import android.Manifest
import android.app.SearchManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.provider.AlarmClock
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.view.KeyEvent
import com.unelora.companion.core.PhoneJournal
import com.unelora.companion.core.PhoneOrder
import com.unelora.companion.core.PhoneOrders
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/** What came of an order, in words to say. [asks] is a press that waits for the person's own yes. */
data class PhoneOutcome(val said: String, val asks: PhoneOrder.Tap? = null, val done: Boolean = true)

/** Carries out one order on this phone or tablet. */
class PhoneHands(private val context: Context, val journal: PhoneJournal) {
    private val audio get() = context.getSystemService(AudioManager::class.java)

    suspend fun perform(order: PhoneOrder, confirmed: Boolean = false): PhoneOutcome {
        val service = PhoneControlService.current ?: return PhoneOutcome(SWITCHED_OFF, done = false)
        return try {
            act(order, service, confirmed)
        } catch (_: ActivityNotFoundException) {
            PhoneOutcome("Este aparato no tiene una app para hacer eso.", done = false)
        }
    }

    /** An order the person gave straight to the phone, noted for the agents. */
    suspend fun obey(order: PhoneOrder, confirmed: Boolean = false): PhoneOutcome = perform(order, confirmed).also {
        if (PhoneControlService.current != null) journal.add(order, it.said, now())
    }

    private suspend fun act(order: PhoneOrder, service: PhoneControlService, confirmed: Boolean): PhoneOutcome = when (order) {
        is PhoneOrder.OpenApp -> open(order.name)
        is PhoneOrder.OpenSite -> { view(order.address); PhoneOutcome("Abrí ${Uri.parse(order.address).host}.") }
        is PhoneOrder.Search -> {
            runCatching { start(Intent(Intent.ACTION_WEB_SEARCH).putExtra(SearchManager.QUERY, order.what)) }
                .onFailure { view("https://www.google.com/search?q=${Uri.encode(order.what)}") }
            PhoneOutcome("Busqué ${order.what}.")
        }
        is PhoneOrder.Route -> {
            runCatching { view("google.navigation:q=${Uri.encode(order.place)}&mode=${when (order.by) { PhoneOrder.Travel.Car -> "d"; PhoneOrder.Travel.Foot -> "w"; PhoneOrder.Travel.Bike -> "b" }}") }
                .recoverCatching { view("geo:0,0?q=${Uri.encode(order.place)}") }
                .onFailure { view("https://www.google.com/maps/dir/?api=1&destination=${Uri.encode(order.place)}") }
            PhoneOutcome("Abrí la ruta a ${order.place}.")
        }
        PhoneOrder.WhereAmI -> {
            runCatching { view("geo:0,0") }.onFailure { view("https://www.google.com/maps") }
            PhoneOutcome("Abrí el mapa donde estás.")
        }
        is PhoneOrder.FindOnMap -> {
            runCatching { view("geo:0,0?q=${Uri.encode(order.what)}") }
                .onFailure { view("https://www.google.com/maps/search/?api=1&query=${Uri.encode(order.what)}") }
            PhoneOutcome("Busqué ${order.what} en el mapa.")
        }
        is PhoneOrder.Call -> withNumber(order.who) { start(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$it"))); "Marqué a ${order.who}. Para llamar, di «toca Llamar»." }
        is PhoneOrder.Message -> withNumber(order.who) { start(Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:$it")).putExtra("sms_body", order.text)); "Escribí el mensaje para ${order.who}. No lo envié." }
        is PhoneOrder.Go -> PhoneOutcome(if (service.go(order.where)) PLACES.getValue(order.where) else "Este aparato no deja hacer eso.")
        is PhoneOrder.Scroll -> {
            var moved = true
            repeat(order.times) { if (moved) { moved = service.scroll(order.down); delay(350) } }
            PhoneOutcome(if (!moved) "No hay más para mover aquí." else if (order.down) "Bajé." else "Subí.")
        }
        is PhoneOrder.Tap -> when (val done = service.tap(order, confirmed)) {
            is PhoneControlService.TapResult.Done -> PhoneOutcome("Toqué ${done.label}.")
            is PhoneControlService.TapResult.Asks -> PhoneOutcome("¿Toco «${done.label}»? Di sí para hacerlo.", asks = order)
            is PhoneControlService.TapResult.Several -> PhoneOutcome("Hay ${done.count} cosas que se llaman ${order.label}. Dime el nombre completo.", done = false)
            PhoneControlService.TapResult.Missing -> PhoneOutcome("No veo ${order.label} en la pantalla.", done = false)
        }
        is PhoneOrder.Type -> written(service.write(order.text), "Escribí ${order.text}. No lo envié.")
        PhoneOrder.ClearField -> written(service.write(null), "Borré el texto.")
        PhoneOrder.ReadScreen -> PhoneOutcome(service.screenText(1_200).replace("\n", ". ").ifEmpty { "No veo texto en la pantalla." })
        is PhoneOrder.Volume -> {
            val top = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val step = (top / 10f).roundToInt().coerceAtLeast(1)
            val to = order.to?.let { (top * it / 100f).roundToInt() } ?: (audio.getStreamVolume(AudioManager.STREAM_MUSIC) + step * (order.by ?: 0))
            audio.setStreamVolume(AudioManager.STREAM_MUSIC, to.coerceIn(0, top), AudioManager.FLAG_SHOW_UI)
            PhoneOutcome("Volumen al ${audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100 / top} por ciento.")
        }
        is PhoneOrder.Media -> {
            for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) audio.dispatchMediaKeyEvent(KeyEvent(action, MEDIA_KEYS.getValue(order.key)))
            PhoneOutcome("Listo.")
        }
        is PhoneOrder.Torch -> {
            val cameras = context.getSystemService(CameraManager::class.java)
            val lit = cameras.cameraIdList.firstOrNull { cameras.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
            if (lit == null) PhoneOutcome("Este aparato no tiene linterna.")
            else runCatching { cameras.setTorchMode(lit, order.on) }.fold({ PhoneOutcome(if (order.on) "Linterna encendida." else "Linterna apagada.") }, { PhoneOutcome("La cámara está ocupada y no pude cambiar la linterna.") })
        }
        is PhoneOrder.Timer -> {
            start(Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, order.seconds).putExtra(AlarmClock.EXTRA_SKIP_UI, true))
            PhoneOutcome("Puse el temporizador.")
        }
        is PhoneOrder.Alarm -> {
            start(Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, order.hour).putExtra(AlarmClock.EXTRA_MINUTES, order.minute).putExtra(AlarmClock.EXTRA_SKIP_UI, true))
            PhoneOutcome("Puse la alarma a las ${order.hour}:${order.minute.toString().padStart(2, '0')}.")
        }
    }

    private fun written(done: Boolean?, said: String) = when (done) { null -> PhoneOutcome("Toca primero dónde escribir.", done = false); true -> PhoneOutcome(said); false -> PhoneOutcome("Ahí no puedo escribir; si es una contraseña, escríbela tú.", done = false) }

    private fun open(name: String): PhoneOutcome {
        val packages = context.packageManager
        val apps = packages.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
        val found = PhoneOrders.pick(name, apps) { it.loadLabel(packages).toString() }.distinctBy { it.activityInfo.packageName }
        val app = when (found.size) { 0 -> return PhoneOutcome("No hay ninguna app que se llame $name.", done = false); 1 -> found[0]; else -> return PhoneOutcome("Hay varias: ${found.take(4).joinToString(", ") { it.loadLabel(packages) }}. Dime cuál.", done = false) }
        val launch = packages.getLaunchIntentForPackage(app.activityInfo.packageName) ?: return PhoneOutcome("No pude abrir $name.")
        start(launch)
        return PhoneOutcome("Abrí ${app.loadLabel(packages)}.")
    }

    /** Two people are never guessed between; one person's mobile wins over their other numbers. */
    private fun withNumber(who: String, act: (String) -> String): PhoneOutcome {
        if (who.all { it.isDigit() || it in " +-()." } && who.count(Char::isDigit) in 3..15) return PhoneOutcome(act(who.filter { it.isDigit() || it == '+' }))
        if (context.checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return PhoneOutcome("Falta el permiso de Contactos. Actívalo en Unelora, en Más.")
        data class Entry(val person: Long, val name: String, val number: String, val mobile: Boolean)
        val entries = mutableListOf<Entry>()
        context.contentResolver.query(Phone.CONTENT_URI, arrayOf(Phone.CONTACT_ID, Phone.DISPLAY_NAME, Phone.NUMBER, Phone.TYPE), null, null, null)?.use { rows ->
            while (rows.moveToNext()) entries += Entry(rows.getLong(0), rows.getString(1).orEmpty(), rows.getString(2).orEmpty(), rows.getInt(3) == Phone.TYPE_MOBILE)
        }
        val people = PhoneOrders.pick(who, entries) { it.name }.groupBy { it.person }.values.toList()
        return when (people.size) {
            0 -> PhoneOutcome("No encuentro a $who en tus contactos.", done = false)
            1 -> PhoneOutcome(act(people[0].let { own -> own.firstOrNull { it.mobile } ?: own[0] }.number.filter { it.isDigit() || it == '+' }))
            else -> PhoneOutcome("Hay ${people.size} contactos que se llaman $who. Dime el nombre completo.")
        }
    }

    private fun view(address: String) = start(Intent(Intent.ACTION_VIEW, Uri.parse(address)))
    private fun start(intent: Intent) = (PhoneControlService.current ?: context).startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

    companion object {
        const val SWITCHED_OFF = "Para manejar este aparato falta activar Unelora en Accesibilidad. Ábrelo en Más, Manejar con la voz."
        fun now(): String = java.time.LocalDateTime.now().format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
        private val PLACES = mapOf(PhoneOrder.Place.Back to "Volví atrás.", PhoneOrder.Place.Home to "Estás en el inicio.", PhoneOrder.Place.Recents to "Aquí están tus apps abiertas.", PhoneOrder.Place.Notifications to "Aquí están tus notificaciones.", PhoneOrder.Place.QuickSettings to "Abrí los ajustes rápidos.", PhoneOrder.Place.Lock to "Pantalla bloqueada.", PhoneOrder.Place.Screenshot to "Captura hecha.")
        private val MEDIA_KEYS = mapOf(PhoneOrder.MediaKey.Play to KeyEvent.KEYCODE_MEDIA_PLAY, PhoneOrder.MediaKey.Pause to KeyEvent.KEYCODE_MEDIA_PAUSE, PhoneOrder.MediaKey.Next to KeyEvent.KEYCODE_MEDIA_NEXT, PhoneOrder.MediaKey.Previous to KeyEvent.KEYCODE_MEDIA_PREVIOUS)
    }
}
