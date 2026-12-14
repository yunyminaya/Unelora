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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

object GlassesCapture {
    private const val TIMEOUT_MS = 15_000L

    suspend fun capture(
        activity: Activity,
        requestPermission: suspend (Permission) -> PermissionStatus,
    ): Result<ByteArray> {
        val sessionReady = CompletableDeferred<DeviceSession?>()
        Wearables.createSession(AutoDeviceSelector())
            .onSuccess { sessionReady.complete(it) }
            .onFailure { _, _ -> sessionReady.complete(null) }
        val session = sessionReady.await()
        if (session == null) {
            Wearables.startRegistration(activity)
            return Result.failure(IllegalStateException("Aprueba la conexión en Meta AI y toca otra vez."))
        }
        var camera: Camera? = null
        return try {
            session.start()
            val started = withTimeoutOrNull(TIMEOUT_MS) {
                session.state.first { it == DeviceSessionState.STARTED }
            }
            if (started == null) return Result.failure(IllegalStateException("No se conectaron las gafas."))

            var status: PermissionStatus = PermissionStatus.Denied
            Wearables.checkPermissionStatus(Permission.CAMERA).onSuccess { status = it }
            if (status != PermissionStatus.Granted) status = requestPermission(Permission.CAMERA)
            if (status != PermissionStatus.Granted) {
                return Result.failure(IllegalStateException("La app Meta AI no dio permiso de cámara a Unelora."))
            }

            val cameraReady = CompletableDeferred<Camera?>()
            session.addCamera(
                StreamConfiguration(videoQuality = VideoQuality.MEDIUM, frameRate = 24, compressVideo = true)
            )
                .onSuccess { cameraReady.complete(it) }
                .onFailure { _, _ -> cameraReady.complete(null) }
            val added = cameraReady.await()
                ?: return Result.failure(IllegalStateException("No se pudo abrir la cámara de las gafas."))
            camera = added
            val stream = added.stream
            stream.start()
            val streaming = withTimeoutOrNull(TIMEOUT_MS) {
                stream.state.first { it == StreamState.STREAMING }
            }
            if (streaming == null) return Result.failure(IllegalStateException("Las gafas no iniciaron el video."))

            val photo = CompletableDeferred<ByteArray>()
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
                        photo.completeExceptionally(IllegalStateException("No se pudo leer la foto."))
                    } else {
                        val out = ByteArrayOutputStream()
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)
                        photo.complete(out.toByteArray())
                    }
                }
                .onFailure { error, _ -> photo.completeExceptionally(IllegalStateException(error.description)) }

            val bytes = withTimeoutOrNull(TIMEOUT_MS) { photo.await() }
            if (bytes == null) Result.failure(IllegalStateException("La cámara no devolvió la foto."))
            else Result.success(bytes)
        } catch (e: Exception) {
            Result.failure(e)
        } finally {
            runCatching { camera?.close() }
            runCatching { session.stop() }
        }
    }
}
