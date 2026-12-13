package com.unelora.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.unelora.companion.Session
import com.unelora.companion.SessionUi
import com.unelora.companion.core.PairingInvite
import com.unelora.companion.core.RoutePolicy
import kotlinx.coroutines.launch

@Composable
fun PairScreen(session: Session, ui: SessionUi, incomingLink: String?, onLinkUsed: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var notice by remember { mutableStateOf<String?>(null) }
    var address by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }

    fun tryLink(link: String) {
        val invite = PairingInvite.parse(link.trim())
        notice = when {
            invite == null -> "Ese enlace no es de emparejamiento de Unelora."
            invite.routes.isEmpty() -> RoutePolicy.REFUSAL
            else -> null
        }
        if (invite != null && invite.routes.isNotEmpty()) scope.launch { session.pair(invite) }
    }

    LaunchedEffect(incomingLink) {
        incomingLink?.let { tryLink(it); onLinkUsed() }
    }

    Surface(Modifier.fillMaxSize()) {
        Column(
            Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(Modifier.widthIn(max = 480.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Spacer(Modifier.height(24.dp))
                Text("Conecta con tu computadora", style = MaterialTheme.typography.headlineSmall)
                Text(
                    "En la computadora, abre Unelora y elige Emparejar un teléfono, o ejecuta unelora pair --phone android. Luego escanea el código.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                Button(
                    onClick = {
                        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
                        GmsBarcodeScanning.getClient(context, options).startScan()
                            .addOnSuccessListener { barcode -> barcode.rawValue?.let(::tryLink) }
                            .addOnFailureListener { notice = "No se pudo abrir el lector de códigos." }
                    },
                    enabled = !ui.pairing,
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Escanear el código") }

                HorizontalDivider()
                Text("O escribe la dirección y el código", style = MaterialTheme.typography.titleSmall)
                OutlinedTextField(
                    value = address,
                    onValueChange = { address = it },
                    label = { Text("Dirección (https:// o .ts.net)") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = code,
                    onValueChange = { code = it },
                    label = { Text("Código") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedButton(
                    onClick = {
                        val invite = PairingInvite.manual(address, code)
                        notice = when {
                            invite == null -> "Revisa la dirección y el código."
                            invite.routes.isEmpty() -> RoutePolicy.REFUSAL
                            else -> null
                        }
                        if (invite != null && invite.routes.isNotEmpty()) scope.launch { session.pair(invite) }
                    },
                    enabled = !ui.pairing && address.isNotBlank() && code.isNotBlank(),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Emparejar") }

                if (ui.pairing) CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
                (notice ?: ui.problem)?.let {
                    Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = { notice = null; session.clearProblem() }) { Text("Entendido") }
                }
            }
        }
    }
}
