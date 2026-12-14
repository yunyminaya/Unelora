package com.unelora.companion.glasses

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.meta.wearable.dat.camera.Camera
import com.meta.wearable.dat.camera.addCamera
import com.meta.wearable.dat.camera.types.PhotoData
import com.meta.wearable.dat.camera.types.StreamConfiguration
import com.meta.wearable.dat.camera.types.StreamState
import com.meta.wearable.dat.camera.types.VideoQuality
import com.meta.wearable.dat.core.Wearables
import com.meta.wearable.dat.core.selectors.AutoDeviceSelector
import com.meta.wearable.dat.core.session.DeviceSession
import com.meta.wearable.dat.core.session.DeviceSessionState
import com.meta.wearable.dat.core.types.Permission
import com.meta.wearable.dat.core.types.PermissionStatus
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

object GlassesStream {
    private const val TIMEOUT_MS = 15_000L
    private const val PREVIEW_INTERVAL_MS = 1_100L
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val captureLock = Mutex()
    private val _preview = MutableStateFlow<Bitmap?>(null)
    val preview: StateFlow<Bitmap?> = _preview.asStateFlow()
    @Volatile private var latestJpeg: ByteArray? = null
    private var session: DeviceSession? = null
    private var camera: Camera? = null
    private var pump: Job? = null

    suspend fun ensureStarted(
        activity: Activity,
        requestPermission: suspend (Permission) -> PermissionStatus,
    ): Result<Unit> {
        if (session != null && camera != null) return Result.success(Unit)
        val result = start(activity, requestPermission)
        if (result.isSuccess) startPreviewPump()
        return result
    }

    private suspend fun start(
        activity: Activity,
        requestPermission: suspend (Permission) -> PermissionStatus,
    ): Result<Unit> {
        stop()
        val sessionReady = CompletableDeferred<DeviceSession?>()
        Wearables.createSession(AutoDeviceSelector())
            .onSuccess { sessionReady.complete(it) }
            .onFailure { _, _ -> sessionReady.complete(null) }
        val created = sessionReady.await()
        if (created == null) {
            Wearables.startRegistration(activity)
            return Result.failure(IllegalStateException("Aprueba la conexión en Meta AI y toca otra vez."))
        }
        var opened: Camera? = null
        return try {
            created.start()
            val started = withTimeoutOrNull(TIMEOUT_MS) {
                created.state.first { it == DeviceSessionState.STARTED }
            }
            if (started == null) return Result.failure(IllegalStateException("No se conectaron las gafas."))

            var status: PermissionStatus = PermissionStatus.Denied
            Wearables.checkPermissionStatus(Permission.CAMERA).onSuccess { status = it }
            if (status != PermissionStatus.Granted) status = requestPermission(Permission.CAMERA)
            if (status != PermissionStatus.Granted) {
                return Result.failure(IllegalStateException("La app Meta AI no dio permiso de cámara a Unelora."))
            }

            val cameraReady = CompletableDeferred<Camera?>()
            created.addCamera(
                StreamConfiguration(videoQuality = VideoQuality.MEDIUM, frameRate = 24, compressVideo = true)
            )
                .onSuccess { cameraReady.complete(it) }
                .onFailure { _, _ -> cameraReady.complete(null) }
            val added = cameraReady.await()
                ?: return Result.failure(IllegalStateException("No se pudo abrir la cámara de las gafas."))
            opened = added
            added.stream.start()
            val streaming = withTimeoutOrNull(TIMEOUT_MS) {
                added.stream.state.first { it == StreamState.STREAMING }
            }
            if (streaming == null) {
                runCatching { added.close() }
                runCatching { created.stop() }
                return Result.failure(IllegalStateException("Las gafas no iniciaron el video."))
            }
            session = created
            camera = added
            Result.success(Unit)
        } catch (e: Exception) {
            runCatching { opened?.close() }
            runCatching { created.stop() }
            Result.failure(e)
        }
    }

    private fun startPreviewPump() {
        pump?.cancel()
        pump = scope.launch {
            while (isActive && camera != null) {
                captureJpeg()?.let { bytes ->
                    latestJpeg = bytes
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let { _preview.value = it }
                }
                delay(PREVIEW_INTERVAL_MS)
            }
        }
    }

    suspend fun currentJpeg(): ByteArray? = latestJpeg ?: captureJpeg()?.also { latestJpeg = it }

    private suspend fun captureJpeg(): ByteArray? = captureLock.withLock {
        val stream = camera?.stream ?: return null
        val photo = CompletableDeferred<ByteArray?>()
        stream.capturePhoto()
            .onSuccess { data ->
                val bitmap: Bitmap? = when (data) {
                    is PhotoData.Bitmap -> data.bitmap
                    is PhotoData.HEIC -> {
                        val buffer = data.data.duplicate().apply { rewind() }
                        val bytes = ByteArray(buffer.remaining())
                        buffer.get(bytes)
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                    }
                    else -> null
                }
                if (bitmap == null) {
                    photo.complete(null)
                } else {
                    val out = ByteArrayOutputStream()
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)
                    photo.complete(out.toByteArray())
                }
            }
            .onFailure { _, _ -> photo.complete(null) }
        withTimeoutOrNull(6_000L) { photo.await() }
    }

    fun stop() {
        pump?.cancel()
        pump = null
        latestJpeg = null
        _preview.value = null
        runCatching { camera?.close() }
        camera = null
        runCatching { session?.stop() }
        session = null
    }
}
