package com.unelora.companion.glasses

import android.Manifest
import android.app.Application
import android.bluetooth.BluetoothAdapter
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.os.Build
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import com.oudmon.ble.base.bluetooth.BleAction
import com.oudmon.ble.base.bluetooth.BleBaseControl
import com.oudmon.ble.base.bluetooth.BleOperateManager
import com.oudmon.ble.base.bluetooth.QCBluetoothCallbackCloneReceiver
import com.oudmon.ble.base.communication.LargeDataHandler
import com.oudmon.ble.base.communication.bigData.resp.GlassesDeviceNotifyListener
import com.oudmon.ble.base.communication.bigData.resp.GlassesDeviceNotifyRsp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

object GlassesCapture {
    val permissions = if (Build.VERSION.SDK_INT >= 31) arrayOf(
        Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN
    ) else arrayOf(Manifest.permission.BLUETOOTH)

    private val lock = Mutex()
    private var initialized = false
    private val sdk get() = LargeDataHandler.getInstance()
    private val ble get() = BleOperateManager.getInstance()
    private val receiver = object : QCBluetoothCallbackCloneReceiver() {
        override fun onServiceDiscovered() {
            sdk.initEnable()
            ble.isReady = true
        }
        override fun connectStatue(device: BluetoothDevice?, connected: Boolean) {
            if (!connected) ble.isReady = false
        }
    }

    private fun supported(name: String?): Boolean {
        val label = name.orEmpty().lowercase()
        return listOf("unelora", "demabon", "heycyan", "x01", "w610", "aimb", "m02", "m08", "gl01", "ag01").any(label::startsWith)
    }

    private suspend fun discover(adapter: BluetoothAdapter): BluetoothDevice {
        val bonded = adapter.bondedDevices.filter { supported(it.name) }
        check(bonded.size < 2) { "Hay varios lentes enlazados. Deja solo el par que quieras usar." }
        bonded.singleOrNull()?.let { return it }
        check(Build.VERSION.SDK_INT >= 31) { "Enlaza los lentes Unelora en Bluetooth y vuelve a conectar." }
        val scanner = adapter.bluetoothLeScanner ?: error("Activa Bluetooth para buscar los lentes.")
        val result = CompletableDeferred<BluetoothDevice>()
        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, scan: ScanResult) {
                val name = scan.scanRecord?.deviceName ?: return
                if (name.startsWith("Unelora", ignoreCase = true)) result.complete(scan.device)
            }

            override fun onScanFailed(errorCode: Int) {
                result.completeExceptionally(IllegalStateException("No se pudo buscar por Bluetooth."))
            }
        }
        scanner.startScan(callback)
        return try {
            withTimeoutOrNull(10000) { result.await() } ?: error("Acerca los lentes o enlázalos desde Bluetooth.")
        } finally {
            scanner.stopScan(callback)
        }
    }

    private suspend fun connect(context: Context) {
        val app = context.applicationContext as Application
        check(permissions.all { app.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) {
            "Permite el acceso a dispositivos cercanos en Ajustes."
        }
        val adapter = app.getSystemService(BluetoothManager::class.java)?.adapter
        check(adapter != null && adapter.isEnabled) { "Activa Bluetooth para conectar los lentes." }
        if (!initialized) {
            LargeDataHandler.getInstance()
            BleOperateManager.getInstance(app).setApplication(app)
            ble.init()
            LocalBroadcastManager.getInstance(app).registerReceiver(receiver, BleAction.getIntentFilter())
            BleBaseControl.getInstance(app).setmContext(app)
            initialized = true
        }
        if (ble.isConnected && ble.isReady) return
        val selected = discover(adapter)
        ble.connectDirectly(selected.address)
        check(withTimeoutOrNull(14000) {
            while (!ble.isConnected || !ble.isReady) delay(200)
            true
        } == true) { "Los lentes no respondieron. Comprueba la conexión Bluetooth." }
    }

    suspend fun command(context: Context, action: String): String = lock.withLock {
        connect(context)
        val result = CompletableDeferred<String>()
        try {
            when (action) {
                "Batería" -> {
                    sdk.addBatteryCallBack("unelora") { _, r -> result.complete("Batería ${r.battery} %") }
                    sdk.syncBattery()
                }
                "Hora" -> sdk.syncTime { _, _ -> result.complete("Hora sincronizada") }
                "Versión" -> sdk.syncDeviceInfo { _, r -> result.complete("Firmware ${r.firmwareVersion}") }
                "Volumen" -> sdk.getVolumeControl { _, r -> result.complete("Música ${r.currVolumeMusic}") }
                "Estado de voz", "Activar voz", "Desactivar voz" ->
                    sdk.aiVoiceWake(action != "Estado de voz", action == "Activar voz") { _, r ->
                        result.complete(if (r.isOpen) "Voz activada" else "Voz desactivada")
                    }
                "Estado de detección", "Activar detección", "Desactivar detección" ->
                    sdk.wearCheck(action != "Estado de detección", action == "Activar detección") { _, r ->
                        result.complete(if (r.isOpen) "Detección activada" else "Detección desactivada")
                    }
                "Archivos" -> sdk.glassesControl(byteArrayOf(2, 4)) { _, r ->
                    if (r.dataType == 4) result.complete("${r.imageCount} fotos · ${r.videoCount} videos · ${r.recordCount} audios")
                }
                else -> {
                    val code = modes.getValue(action)
                    sdk.glassesControl(byteArrayOf(2, 1, code.toByte())) { _, r ->
                        if (r.dataType == 1) result.complete(if (r.errorCode == 0) "Orden confirmada · $action" else "Los lentes rechazaron la orden.")
                    }
                }
            }
            withTimeoutOrNull(9000) { result.await() } ?: error("Sin confirmación de los lentes.")
        } finally {
            sdk.removeBatteryCallBack("unelora")
            sdk.removeGlassesControlCallback()
        }
    }

    private val modes = mapOf("Foto" to 1, "Grabar video" to 2, "Detener video" to 3,
        "Grabar audio" to 8, "Detener audio" to 12, "Localizar" to 13)
    val buttons = listOf("Batería", "Versión", "Archivos", "Hora", "Volumen") + modes.keys + listOf(
        "Estado de voz", "Activar voz", "Desactivar voz", "Estado de detección", "Activar detección", "Desactivar detección"
    )

    suspend fun capture(context: Context): Result<ByteArray> = runCatching {
        lock.withLock {
            connect(context)
            val image = CompletableDeferred<ByteArray>()
            val listener = object : GlassesDeviceNotifyListener() {
                override fun parseData(cmdType: Int, response: GlassesDeviceNotifyRsp) {
                    if (response.loadData?.getOrNull(6)?.toInt() != 2 || image.isCompleted) return
                    sdk.getPictureThumbnails { _, ok, data ->
                        if (ok && data != null && data.isNotEmpty()) image.complete(data)
                        else image.completeExceptionally(IllegalStateException("No se recibió la foto."))
                    }
                }
            }
            sdk.addOutDeviceListener(101, listener)
            try {
                sdk.glassesControl(byteArrayOf(2, 1, 6, 2, 2, 2)) { _, r ->
                    if (r.errorCode != 0) image.completeExceptionally(IllegalStateException("Cámara ocupada."))
                }
                val data = withTimeoutOrNull(30000) { image.await() } ?: error("La cámara no respondió.")
                val info = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(data, 0, data.size, info)
                check(info.outWidth > 0 && info.outHeight > 0) { "Imagen recibida no válida." }
                data
            } finally {
                image.cancel()
                sdk.removeOutDeviceListener(101)
                sdk.removeGlassesControlCallback()
            }
        }
    }
}
