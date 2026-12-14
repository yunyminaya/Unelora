package com.unelora.companion.ui

import android.app.Activity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.draw.clip
import com.unelora.companion.Session
import com.unelora.companion.SessionUi
import com.unelora.companion.core.ChatRef
import com.unelora.companion.core.Message
import com.unelora.companion.core.OptionCard
import com.unelora.companion.glasses.GlassesCapture
import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import android.location.LocationManager
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.unelora.companion.glasses.GlassesStream
import com.unelora.companion.glasses.PeopleStore
import com.unelora.companion.glasses.SavedPlacesStore
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.asImageBitmap
import com.meta.wearable.dat.core.Wearables
import com.meta.wearable.dat.core.types.PermissionStatus
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatPane(session: Session, ui: SessionUi, chat: ChatRef, onBack: (() -> Unit)?) {
    val messages = ui.state.messages(chat.threadId).filter { it.isConversation || it.card != null }
    val streaming = ui.state.streaming[chat.threadId]
    val canLoadOlder = ui.state.hasMore[chat.threadId] == true
    val list = rememberLazyListState()
    val liveCalls = (androidx.compose.ui.platform.LocalContext.current.applicationContext as com.unelora.companion.UneloraApp).liveCalls
    val walkie = (androidx.compose.ui.platform.LocalContext.current.applicationContext as com.unelora.companion.UneloraApp).walkie
    val walkieContinuous by walkie.continuous.collectAsState()
    val glassesPreview by GlassesStream.preview.collectAsState()
    val call by liveCalls.ui.collectAsState()
    val remote = liveCalls.remoteCall(ui.state.liveCall, chat.threadId)
    var draft by rememberSaveable(chat.threadId) { mutableStateOf("") }

    val glassesContext = androidx.compose.ui.platform.LocalContext.current
    val glassesActivity = glassesContext as? Activity
    val glassesScope = rememberCoroutineScope()
    var glassesBusy by remember { mutableStateOf(false) }
    var glassesError by remember { mutableStateOf<String?>(null) }
    var locationPending by remember { mutableStateOf(false) }
    var showingPersonDialog by remember { mutableStateOf(false) }
    var personName by remember { mutableStateOf("") }
    var pendingPersonPhoto by remember { mutableStateOf<ByteArray?>(null) }
    var showingPlaceDialog by remember { mutableStateOf(false) }
    var placeName by remember { mutableStateOf("") }
    var pendingPlaceLat by remember { mutableStateOf<Double?>(null) }
    var pendingPlaceLon by remember { mutableStateOf<Double?>(null) }
    val locationPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
        if (locationPending && grants.values.any { it }) {
            locationPending = false
            val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
            @Suppress("MissingPermission")
            val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
            if (loc != null) {
                session.send(chat, "Estoy en lat ${loc.latitude}, lon ${loc.longitude}. Búscame lugares cerca o dime qué hay alrededor.")
            } else {
                glassesError = "No pude obtener la ubicación; abre Mapas y prueba otra vez."
            }
        } else {
            locationPending = false
            glassesError = "Unelora necesita permiso de ubicación para eso."
        }
    }
    var permissionContinuation by remember { mutableStateOf<CancellableContinuation<PermissionStatus>?>(null) }
    val sendPosition: () -> Unit = {
        val granted = ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (granted) {
            val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
            @Suppress("MissingPermission")
            val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
            if (loc != null) {
                session.send(chat, "Estoy en lat ${loc.latitude}, lon ${loc.longitude}. Búscame lugares cerca o dime qué hay alrededor.")
            } else {
                glassesError = "No pude obtener la ubicación; abre Mapas y prueba otra vez."
            }
        } else {
            locationPending = true
            locationPermissionLauncher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }
    }
    val glassesPermissionLauncher = rememberLauncherForActivityResult(Wearables.RequestPermissionContract()) { result ->
        permissionContinuation?.resume(result.getOrDefault(PermissionStatus.Denied))
        permissionContinuation = null
    }
    val captureWithGlasses: (String) -> Unit = { prompt ->
        val activity = glassesActivity
        if (activity != null && !glassesBusy) {
            glassesBusy = true
            glassesError = null
            glassesScope.launch {
                val result = GlassesCapture.capture(activity) { permission ->
                    suspendCancellableCoroutine { continuation ->
                        permissionContinuation = continuation
                        continuation.invokeOnCancellation { permissionContinuation = null }
                        glassesPermissionLauncher.launch(permission)
                    }
                }
                result.onSuccess { bytes ->
                    val text = if (prompt.isNotBlank()) prompt else draft.trim()
                    session.sendWithImage(chat, text, bytes)
                    if (prompt.isBlank()) draft = ""
                }.onFailure { error ->
                    glassesError = error.message ?: "No se pudo usar las gafas."
                }
                glassesBusy = false
            }
        }
    }

    LaunchedEffect(chat.threadId) { session.markRead(chat) }

    // New lines go in at index 0 of the reversed list, and a keyed list keeps the line that was at the bottom where
    // it was, so a reply or a question card would land below the screen. Follow the conversation while the reader is
    // at the bottom (a reply, a card and the streaming line can all arrive at once); leave them be when they scrolled
    // up to read older lines.
    val newest = messages.lastOrNull()?.id
    LaunchedEffect(chat.threadId, newest, streaming.isNullOrEmpty()) {
        if (list.firstVisibleItemIndex <= 3) list.animateScrollToItem(0)
    }

    // The list is reversed, so the last visible index is the oldest line on screen.
    LaunchedEffect(chat.threadId, canLoadOlder, messages.size) {
        snapshotFlow { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index }
            .collect { last -> if (canLoadOlder && last != null && last >= messages.size - 3) session.loadOlder(chat.threadId) }
    }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text(chatTitle(chat), maxLines = 1) },
            navigationIcon = {
                if (onBack != null) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver") }
                }
            },
            actions = { if (chat is ChatRef.BotChat) LiveCallButton(liveCalls, call, chat, remote) },
        )
        LiveCallBar(liveCalls, call, chat.threadId, remote)
        LazyColumn(
            state = list,
            reverseLayout = true,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (!streaming.isNullOrEmpty()) {
                item(key = "streaming") { Bubble(text = streaming, mine = false, faded = true) }
            }
            items(messages.asReversed(), key = { it.id }) { message ->
                MessageRow(message) { choice -> message.card?.let { session.answer(chat.threadId, it, choice) } }
            }
        }
        if (walkieContinuous) {
            glassesPreview?.let { bitmap ->
                Image(
                    bitmap = bitmap.asImageBitmap(),
                    contentDescription = "Cámara de las gafas",
                    contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                    modifier = Modifier.padding(horizontal = 12.dp).height(90.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp)),
                )
            }
        }
        if (showingPlaceDialog) {
            AlertDialog(
                onDismissRequest = { showingPlaceDialog = false },
                title = { Text("Guardar sitio") },
                text = {
                    OutlinedTextField(
                        value = placeName,
                        onValueChange = { placeName = it },
                        label = { Text("Nombre del sitio") },
                    )
                },
                confirmButton = {
                    TextButton(onClick = {
                        val lat = pendingPlaceLat
                        val lon = pendingPlaceLon
                        if (lat != null && lon != null && placeName.isNotBlank()) {
                            SavedPlacesStore.save(glassesContext, placeName, lat, lon)
                            glassesError = "Sitio guardado: $placeName"
                        }
                        showingPlaceDialog = false
                    }) { Text("Guardar") }
                },
                dismissButton = {
                    TextButton(onClick = { showingPlaceDialog = false }) { Text("Cancelar") }
                },
            )
        }
        if (showingPersonDialog) {
            AlertDialog(
                onDismissRequest = { showingPersonDialog = false; pendingPersonPhoto = null },
                title = { Text("Guardar persona") },
                text = {
                    OutlinedTextField(
                        value = personName,
                        onValueChange = { personName = it },
                        label = { Text("Nombre") },
                    )
                },
                confirmButton = {
                    TextButton(onClick = {
                        val photo = pendingPersonPhoto
                        if (photo != null && personName.isNotBlank()) {
                            PeopleStore.save(glassesContext, personName, photo)
                            glassesError = "Guardada: $personName"
                        }
                        showingPersonDialog = false
                        pendingPersonPhoto = null
                    }) { Text("Guardar") }
                },
                dismissButton = {
                    TextButton(onClick = { showingPersonDialog = false; pendingPersonPhoto = null }) { Text("Cancelar") }
                },
            )
        }
        glassesError?.let {
            Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 12.dp))
        }
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = {
                val activity = glassesActivity
                if (activity != null && !glassesBusy) {
                    glassesBusy = true
                    glassesError = null
                    glassesScope.launch {
                        val result = GlassesCapture.capture(activity) { permission ->
                            suspendCancellableCoroutine { continuation ->
                                permissionContinuation = continuation
                                continuation.invokeOnCancellation { permissionContinuation = null }
                                glassesPermissionLauncher.launch(permission)
                            }
                        }
                        result.onSuccess { bytes ->
                            pendingPersonPhoto = bytes
                            personName = ""
                            showingPersonDialog = true
                        }.onFailure { error ->
                            glassesError = error.message ?: "No se pudo usar las gafas."
                        }
                        glassesBusy = false
                    }
                }
            }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Guardar persona")
            }
            TextButton(onClick = {
                val activity = glassesActivity
                if (activity != null && !glassesBusy) {
                    val people = PeopleStore.list(glassesContext)
                    if (people.isEmpty()) {
                        glassesError = "No hay personas guardadas. Usa primero Guardar persona."
                    } else {
                        glassesBusy = true
                        glassesError = null
                        glassesScope.launch {
                            val result = GlassesCapture.capture(activity) { permission ->
                                suspendCancellableCoroutine { continuation ->
                                    permissionContinuation = continuation
                                    continuation.invokeOnCancellation { permissionContinuation = null }
                                    glassesPermissionLauncher.launch(permission)
                                }
                            }
                            result.onSuccess { bytes ->
                                val images = ArrayList<Pair<String, ByteArray>>()
                                images.add("Glasses.jpg" to bytes)
                                people.take(8).forEach { person ->
                                    runCatching { images.add("Persona-${person.name}.jpg" to person.file.readBytes()) }
                                }
                                val names = people.take(8).joinToString(", ") { it.name }
                                val prompt = "La primera foto es la persona que tengo delante. Las demás son personas guardadas con su permiso. Dime cuál es y su nombre si coincide: $names. Si no coincide con ninguna, dilo."
                                session.sendWithImages(chat, prompt, images)
                            }.onFailure { error ->
                                glassesError = error.message ?: "No se pudo usar las gafas."
                            }
                            glassesBusy = false
                        }
                    }
                }
            }, enabled = glassesActivity != null && !glassesBusy) {
                Text("¿Quién es?")
            }
            TextButton(onClick = {
                val activity = glassesActivity
                if (activity != null && !glassesBusy) {
                    glassesBusy = true
                    glassesError = null
                    glassesScope.launch {
                        val result = GlassesCapture.capture(activity) { permission ->
                            suspendCancellableCoroutine { continuation ->
                                permissionContinuation = continuation
                                continuation.invokeOnCancellation { permissionContinuation = null }
                                glassesPermissionLauncher.launch(permission)
                            }
                        }
                        result.onSuccess { bytes ->
                            val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                            @Suppress("MissingPermission")
                            val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                            val prompt = if (loc != null) "Tomé esta foto en lat ${loc.latitude}, lon ${loc.longitude}. Márcala en el mapa y dime qué hay cerca." else "Tomé esta foto con las gafas; dime qué se ve y ofrécete a marcarla en el mapa cuando tenga ubicación."
                            session.sendWithImage(chat, prompt, bytes)
                        }.onFailure { error ->
                            glassesError = error.message ?: "No se pudo usar las gafas."
                        }
                        glassesBusy = false
                    }
                }
            }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Foto con ubicación")
            }
            TextButton(onClick = { captureWithGlasses("Envía esta foto a un cliente por WhatsApp. Pregúntame a quién y qué mensaje quiere.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Enviar foto")
            }
            TextButton(onClick = {
                session.send(chat, "Busca en mis momentos guardados el que te diga; pregúntame qué busco.")
            }) {
                Text("Buscar momento")
            }
            TextButton(onClick = { captureWithGlasses("Guarda este momento y lo que ves en la foto para poder encontrarlo después por lo que dije o vi.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Guardar momento")
            }
            TextButton(onClick = { captureWithGlasses("Registra este comprobante o etiqueta en vendoto: lee los datos y guárdalos.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Comprobante")
            }
            TextButton(onClick = { captureWithGlasses("Publica de inmediato esta foto en todas las redes de vendoto (TikTok, Instagram y Keeloke) con título, descripción y precio. Si falta una sesión, dime cuál.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Publicar")
            }
            TextButton(onClick = { captureWithGlasses("Prepara una cotización en PDF con este producto para un cliente.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Cotizar")
            }
            TextButton(onClick = { captureWithGlasses("Registra este pedido con el producto de la foto.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Pedido")
            }
            TextButton(onClick = { captureWithGlasses("Cuenta el inventario que se ve en la foto y dime la cantidad.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Inventario")
            }
            TextButton(onClick = { captureWithGlasses("Mira el producto de la foto y dime cuánto stock tengo de esto en vendoto.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Stock")
            }
            TextButton(onClick = { captureWithGlasses("Busca este producto en CJ y proveedores: precio, costo de envío y enlace.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Proveedor")
            }
            TextButton(onClick = { captureWithGlasses("Busca y compara precios de este producto en tiendas y marketplaces.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Precio")
            }
            TextButton(onClick = { captureWithGlasses("Lee el texto de la foto y explícamelo en español.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Leer")
            }
            TextButton(onClick = { captureWithGlasses("Traduce al español el texto de la foto.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Traducir")
            }
            TextButton(onClick = { captureWithGlasses("Resume en español lo que se ve en la foto.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Resumir")
            }
            TextButton(onClick = { captureWithGlasses("Lee en voz alta todo el texto de la foto y después dame un resumen breve en español.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Leer en voz alta")
            }
            TextButton(onClick = { captureWithGlasses("Traduce al español lo que dice la otra persona en esta conversación y prepárame la respuesta en su idioma; primero dime la traducción.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Traducir conversación")
            }
            TextButton(onClick = { captureWithGlasses("Lee la placa del vehículo de la foto: dime el número y el estado o país. Si hay datos públicos del vehículo, dímelos; no inventes.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Placa")
            }
            TextButton(onClick = { captureWithGlasses("Lee el código o la etiqueta del producto de la foto y búscame precio, stock en vendoto y en CJ, con enlaces.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Escanear producto")
            }
            TextButton(onClick = { captureWithGlasses("Guarda esta foto como evidencia privada en mi cuenta con fecha, hora y ubicación si la tengo; no la publiques ni la compartas.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Guardar evidencia")
            }
            TextButton(onClick = { captureWithGlasses("Identifica en español lo que se ve en la foto: qué es, para qué sirve o qué especie es, con datos ciertos.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Identificar")
            }
            TextButton(onClick = { captureWithGlasses("Dime qué lugar, edificio o monumento es el de la foto y dame su historia y datos importantes en español.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Guía del lugar")
            }
            TextButton(onClick = { captureWithGlasses("Explícame paso a paso en español cómo hacer o arreglar lo que se ve en la foto.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Ayuda paso a paso")
            }
            TextButton(onClick = { captureWithGlasses("Describe en español todo lo que se ve delante de mí: personas, obstáculos, objetos y ambiente, de forma útil para alguien con baja visión.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Describir")
            }
            TextButton(onClick = { captureWithGlasses("Mira lo que tengo y dime una receta en español con pasos; si es un plato de la foto, dame los ingredientes y la preparación.") }, enabled = glassesActivity != null && !glassesBusy) {
                Text("Receta")
            }
            TextButton(onClick = { session.send(chat, "Dime mi agenda de hoy y mañana en español.") }) {
                Text("Agenda")
            }
            TextButton(onClick = { session.send(chat, "Crea un evento en mi calendario: pregúntame qué, el día y la hora.") }) {
                Text("Crear evento")
            }
            TextButton(onClick = { session.send(chat, "Léeme y resúmeme los correos importantes de hoy; dime cuáles necesitan respuesta.") }) {
                Text("Correos")
            }
            TextButton(onClick = { session.send(chat, "Léeme los mensajes nuevos de WhatsApp y ayúdame a responder.") }) {
                Text("WhatsApp")
            }
            TextButton(onClick = { session.send(chat, "Dime el clima de ahora y las próximas horas donde estoy.") }) {
                Text("Clima")
            }
            TextButton(onClick = { session.send(chat, "Dame las noticias más importantes de ahora en español, en cinco puntos.") }) {
                Text("Noticias")
            }
            TextButton(onClick = { session.send(chat, "Controla mi música: pregúntame qué quiero escuchar, pausar o saltar.") }) {
                Text("Música")
            }
            TextButton(onClick = { session.send(chat, "Crea un recordatorio con lo que te diga: pregúntame qué y cuándo.") }) {
                Text("Recordatorio")
            }
            TextButton(onClick = { session.send(chat, "Voy a dictarte una nota: pregúntame qué quiero guardar y guárdala en mis notas.") }) {
                Text("Nota")
            }
            TextButton(onClick = { session.send(chat, "Dame indicaciones paso a paso para caminar desde donde estoy hasta el destino que te diga.") }) {
                Text("Navegar caminando")
            }
            TextButton(onClick = { session.send(chat, "Muéstrame la cámara de la casa y dime si hay alguien; avísame solo a mí.") }) {
                Text("Cámara de la casa")
            }
            TextButton(onClick = {
                val granted = ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                    @Suppress("MissingPermission")
                    val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                    val where = if (loc != null) "lat ${loc.latitude}, lon ${loc.longitude}" else "ubicación no disponible"
                    session.send(chat, "EMERGENCIA: comparte mi ubicación ($where) y avisa a Cristina al +1 614 956 8339 ahora.")
                } else {
                    glassesError = "Primero toca Ubicación y da el permiso."
                }
            }) {
                Text("Emergencia")
            }
            TextButton(onClick = {
                val granted = ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                    @Suppress("MissingPermission")
                    val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                    val prompt = if (loc != null) "Busca casas y terrenos en venta cerca de lat ${loc.latitude}, lon ${loc.longitude} y dime los mejores con precio y enlace." else "Busca casas y terrenos en venta en mi zona y dime los mejores con precio y enlace."
                    session.send(chat, prompt)
                } else {
                    glassesError = "Primero toca Ubicación y da el permiso."
                }
            }) {
                Text("Casas")
            }
            TextButton(onClick = {
                val granted = ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                    @Suppress("MissingPermission")
                    val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                    val where = if (loc != null) "lat ${loc.latitude}, lon ${loc.longitude}" else "ubicación no disponible"
                    session.send(chat, "Comparte mi ubicación actual ($where) y mándasela a Cristina al +1 614 956 8339.")
                } else {
                    glassesError = "Primero toca Ubicación y da el permiso."
                }
            }) {
                Text("Compartir ubicación")
            }
            TextButton(onClick = {
                val granted = ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                    @Suppress("MissingPermission")
                    val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                    val prompt = if (loc != null) "Dame la ruta más rápida desde lat ${loc.latitude}, lon ${loc.longitude} hasta el destino que te diga; pregúntame el destino." else "Dame la ruta más rápida hasta el destino que te diga; pregúntame el destino y desde dónde salgo."
                    session.send(chat, prompt)
                } else {
                    glassesError = "Primero toca Ubicación y da el permiso."
                }
            }) {
                Text("Ruta")
            }
            TextButton(onClick = {
                session.send(chat, "Quiero un aviso por zona: avísame cuando pase cerca de un lugar. Pregúntame la dirección y cuándo.")
            }) {
                Text("Aviso por zona")
            }
            TextButton(onClick = sendPosition) {
                Text("Ubicación")
            }
            TextButton(onClick = {
                session.send(chat, "Revisa el estado de la casa: cámaras y sensores conectados. Avísame si hay algo raro.")
            }) {
                Text("Casa")
            }
            TextButton(onClick = {
                session.send(chat, "Actúa en modo tienda: te muestro productos con las gafas y me das la ficha del producto, precio y una respuesta lista para el cliente.")
            }) {
                Text("Modo tienda")
            }
            TextButton(onClick = {
                session.send(chat, "Muéstrame en el mapa los clientes y entregas de vendoto.")
            }) {
                Text("Entregas")
            }
            TextButton(onClick = {
                val places = SavedPlacesStore.list(glassesContext)
                val prompt = if (places.isEmpty()) {
                    "Dime mis sitios guardados con sus notas."
                } else {
                    "Mis sitios guardados: " + places.joinToString("; ") { "${it.name} (lat ${it.latitude}, lon ${it.longitude})" } + ". Muéstrame qué hay cerca de ellos o dime cuáles tengo."
                }
                session.send(chat, prompt)
            }) {
                Text("Sitios")
            }
            TextButton(onClick = {
                val granted = ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(glassesContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                    @Suppress("MissingPermission")
                    val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                    if (loc != null) {
                        pendingPlaceLat = loc.latitude
                        pendingPlaceLon = loc.longitude
                        placeName = ""
                        showingPlaceDialog = true
                    } else {
                        glassesError = "No pude obtener la ubicación; abre Mapas y prueba otra vez."
                    }
                } else {
                    glassesError = "Primero toca Ubicación y da el permiso."
                }
            }) {
                Text("Guardar sitio")
            }
            TextButton(onClick = {
                session.send(chat, "Estás en modo reunión: toma notas de lo que se dice y al final dame un resumen en español con quién dijo qué, acuerdos y tareas.")
            }) {
                Text("Reunión")
            }
            TextButton(onClick = {
                val activity = glassesActivity
                if (activity != null) {
                    val lm = glassesContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                    @Suppress("MissingPermission")
                    val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                    val uri = if (loc != null) Uri.parse("geo:${loc.latitude},${loc.longitude}?q=${loc.latitude},${loc.longitude}") else Uri.parse("geo:0,0?q=mi ubicación")
                    runCatching { activity.startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                        .onFailure { glassesError = "No hay app de mapas en el teléfono." }
                }
            }) {
                Text("Mapa")
            }
            TextButton(onClick = {
                session.send(chat, "Dime cómo están las gafas: batería y conexión.")
            }) {
                Text("Estado gafas")
            }
            TextButton(onClick = {
                session.send(chat, "Estás en modo transmisión en vivo. Plataformas: YouTube, Instagram, TikTok y Keeloke. Actúa como asistente de la transmisión: lee los comentarios en vivo de la cuenta iniciada en el navegador, dime cuántos espectadores hay, contesta a los clientes con precios y stock reales de vendoto, apunta interesados y pedidos, y al terminar pasa el resumen a Ventas y Atención. Pregúntame en qué cuenta o enlace está la transmisión si lo necesitas.")
            }) {
                Text("En vivo")
            }
        }
        Row(
            Modifier.fillMaxWidth().imePadding().navigationBarsPadding().padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = { captureWithGlasses("") }, enabled = glassesActivity != null && !glassesBusy) {
                Text(if (glassesBusy) "Gafas…" else "Gafas")
            }
            TextButton(onClick = {
                if (walkieContinuous) {
                    walkie.stopContinuous()
                    GlassesStream.stop()
                } else {
                    val activity = glassesActivity
                    if (activity != null) {
                        glassesScope.launch {
                            val started = GlassesStream.ensureStarted(activity) { permission ->
                                suspendCancellableCoroutine { continuation ->
                                    permissionContinuation = continuation
                                    continuation.invokeOnCancellation { permissionContinuation = null }
                                    glassesPermissionLauncher.launch(permission)
                                }
                            }
                            started.onFailure { error ->
                                glassesError = error.message ?: "No se pudo encender la cámara de las gafas."
                            }
                            walkie.startContinuous(chat) { GlassesStream.currentJpeg() }
                        }
                    }
                }
            }, enabled = walkieContinuous || glassesActivity != null) {
                Text(if (walkieContinuous) "Parar" else "Continuo")
            }
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                placeholder = { Text("Escribe a ${chat.name}") },
                maxLines = 6,
                modifier = Modifier.weight(1f),
            )
            if (draft.isBlank()) {
                WalkieButton((androidx.compose.ui.platform.LocalContext.current.applicationContext as com.unelora.companion.UneloraApp).walkie, chat)
            }
            IconButton(
                onClick = {
                    val text = draft.trim()
                    if (text.isNotEmpty()) {
                        session.send(chat, text)
                        draft = ""
                    }
                },
                enabled = draft.isNotBlank(),
            ) { Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Enviar") }
        }
    }
}

@Composable
private fun MessageRow(message: Message, onChoose: (String) -> Unit) {
    val card = message.card
    if (card != null) {
        CardRow(message, card, onChoose)
    } else {
        Bubble(text = message.text.orEmpty(), mine = message.isUser, author = message.from?.name?.takeIf { it.isNotBlank() })
    }
}

@Composable
private fun Bubble(text: String, mine: Boolean, faded: Boolean = false, author: String? = null) {
    Box(Modifier.fillMaxWidth(), contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart) {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = if (mine) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.widthIn(max = 560.dp),
        ) {
            Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                author?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary) }
                Text(
                    text,
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (faded) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CardRow(message: Message, card: OptionCard, onChoose: (String) -> Unit) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 2.dp,
        modifier = Modifier.fillMaxWidth().widthIn(max = 560.dp),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (card.title.isNotBlank()) Text(card.title, style = MaterialTheme.typography.titleSmall)
            if (card.subtitle.isNotBlank()) Text(card.subtitle, style = MaterialTheme.typography.bodyMedium)
            message.text?.takeIf { it.isNotBlank() && it != card.subtitle }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            when {
                card.tapOptions.isNotEmpty() -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    card.tapOptions.forEach { option ->
                        if (OptionCard.isRefusal(option)) OutlinedButton(onClick = { onChoose(option) }) { Text(option) }
                        else FilledTonalButton(onClick = { onChoose(option) }) { Text(option) }
                    }
                }
                card.isPending -> Text(
                    "Responde esto en la computadora.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                else -> (card.answeredText ?: card.answered)?.let {
                    Text("Respondiste: $it", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}
