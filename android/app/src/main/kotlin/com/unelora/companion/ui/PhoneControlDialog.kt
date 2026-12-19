package com.unelora.companion.ui

import android.Manifest
import android.content.Intent
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import com.unelora.companion.phone.PhoneControlService

/** What switching on voice control lets Unelora see and do, said before Android's own screen asks. */
@Composable
fun PhoneControlDialog(onClose: () -> Unit) {
    val context = LocalContext.current
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        onClose()
    }
    val on = PhoneControlService.current != null
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(if (on) "Ya puedes manejarlo con la voz" else "Manejar con la voz") },
        text = {
            Text(
                if (on) "Toca el botón de accesibilidad en cualquier app y habla: «abre YouTube», «baja», «toca Buscar», «llévame a casa». Lo que Unelora no conozca se lo pide a tu agente."
                else "Unelora abrirá apps, tocará, escribirá y leerá la pantalla cuando se lo pidas. Si se lo pides a tu agente, le llega el texto de la pantalla. No lee contraseñas, y pregunta antes de enviar, pagar o borrar.\n\nEn la pantalla siguiente, activa «Unelora: manejar con la voz».",
            )
        },
        confirmButton = { TextButton(onClick = { if (on) onClose() else ask.launch(arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.READ_CONTACTS)) }) { Text(if (on) "Listo" else "Continuar") } },
        dismissButton = { if (!on) TextButton(onClick = onClose) { Text("Ahora no") } },
    )
}
