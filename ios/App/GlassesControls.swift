import Foundation
import CompanionCore

enum LensAction: String, CaseIterable, Identifiable {
    case photo = "Guardar foto en los lentes"
    case video = "Grabar video"
    case stopVideo = "Detener video"
    case audio = "Grabar audio"
    case stopAudio = "Detener audio"
    case battery = "Consultar batería"
    case media = "Contar fotos, videos y audios"
    case version = "Consultar versión"
    case clock = "Sincronizar hora"
    case locate = "Localizar lentes"
    case wakeStatus = "Consultar activación por voz"
    case wakeOn = "Activar voz de los lentes"
    case wakeOff = "Desactivar voz de los lentes"
    case wearStatus = "Consultar detección de uso"
    case wearOn = "Activar detección de uso"
    case wearOff = "Desactivar detección de uso"
    case volume = "Consultar volumen"
    case volumeUp = "Subir volumen"
    case volumeDown = "Bajar volumen"
    case restart = "Reiniciar lentes"
    case videoInfo = "Consultar ajustes de video"
    case audioInfo = "Consultar ajustes de audio"

    var id: String { rawValue }

    init?(_ command: GlassesCommand) {
        switch command {
        case .photo: self = .photo
        case .video: self = .video
        case .stopVideo: self = .stopVideo
        case .audio: self = .audio
        case .stopAudio: self = .stopAudio
        case .battery: self = .battery
        case .locate: self = .locate
        case .media: self = .media
        case .version: self = .version
        case .clock: self = .clock
        case .wakeStatus: self = .wakeStatus
        case .wakeOn: self = .wakeOn
        case .wakeOff: self = .wakeOff
        case .wearStatus: self = .wearStatus
        case .wearOn: self = .wearOn
        case .wearOff: self = .wearOff
        case .volume: self = .volume
        case .videoInfo: self = .videoInfo
        case .audioInfo: self = .audioInfo
        case .volumeUp: self = .volumeUp
        case .volumeDown: self = .volumeDown
        case .restart: self = .restart
        case .message, .wake, .download: return nil
        }
    }
}

#if !targetEnvironment(simulator)
import QCSDK

@MainActor
private final class LensReply {
    private var continuation: CheckedContinuation<String, Error>?

    init(_ continuation: CheckedContinuation<String, Error>) {
        self.continuation = continuation
    }

    nonisolated func finish(_ text: String?) {
        Task { @MainActor in
            guard let continuation else { return }
            self.continuation = nil
            if let text {
                continuation.resume(returning: text)
            } else {
                continuation.resume(throwing: GlassesCameraError.commandFailed)
            }
        }
    }

    func send(_ action: LensAction) {
        let fail = { self.finish(nil) }
        func mode(_ value: QCOperatorDeviceMode, _ result: String) {
            QCSDKCmdCreator.setDeviceMode(value, success: { self.finish(result) }, fail: { _ in fail() })
        }
        switch action {
        case .photo: mode(.photo, "Los lentes confirmaron la orden de foto.")
        case .video: mode(.video, "Video iniciado.")
        case .stopVideo: mode(.videoStop, "Video detenido.")
        case .audio: mode(.audio, "Audio iniciado.")
        case .stopAudio: mode(.audioStop, "Audio detenido.")
        case .locate: mode(.findDevice, "Señal de localización enviada.")
        case .battery:
            QCSDKCmdCreator.getDeviceBattery({ level, charging in
                self.finish((0...100).contains(level) ? "Batería \(level) %\(charging ? " · Cargando" : "")" : nil)
            }, fail: fail)
        case .media:
            QCSDKCmdCreator.getDeviceMedia({ photos, videos, audio, _ in
                self.finish("\(photos) fotos · \(videos) videos · \(audio) audios")
            }, fail: fail)
        case .version:
            QCSDKCmdCreator.getDeviceVersionInfoSuccess({ hardware, firmware, _, _ in
                self.finish("Hardware \(hardware) · Firmware \(firmware)")
            }, fail: fail)
        case .clock:
            QCSDKCmdCreator.setupDeviceDateTime { ok, _ in self.finish(ok ? "Hora sincronizada." : nil) }
        case .wakeStatus, .wearStatus:
            let result: (Bool, Error?, Any?) -> Void = { ok, _, value in
                guard ok, let enabled = value as? Bool else { fail(); return }
                self.finish(enabled ? "Activada" : "Desactivada")
            }
            if action == .wakeStatus { QCSDKCmdCreator.getVoiceWakeup { ok, error, value in result(ok, error, value) } }
            else { QCSDKCmdCreator.getWearingDetection { ok, error, value in result(ok, error, value) } }
        case .wakeOn, .wakeOff:
            QCSDKCmdCreator.setVoiceWakeup(action == .wakeOn) { ok, _, _ in
                self.finish(ok ? "Ajuste de voz confirmado." : nil)
            }
        case .wearOn, .wearOff:
            QCSDKCmdCreator.setWearingDetection(action == .wearOn) { ok, _, _ in
                self.finish(ok ? "Detección de uso actualizada." : nil)
            }
        case .volume:
            QCSDKCmdCreator.getVolumeWithFinished { ok, _, value in
                guard ok, let v = value as? QCVolumeInfoModel else { fail(); return }
                self.finish("Música \(v.musicCurrent) · Llamadas \(v.callCurrent) · Sistema \(v.systemCurrent)")
            }
        case .volumeUp, .volumeDown:
            QCSDKCmdCreator.getVolumeWithFinished { ok, _, value in
                guard ok, let v = value as? QCVolumeInfoModel else { fail(); return }
                func moved(_ now: Int, _ low: Int, _ high: Int) -> Int {
                    let step = max(1, (high - low) / 5)
                    return min(high, max(low, now + (action == .volumeUp ? step : -step)))
                }
                v.musicCurrent = moved(v.musicCurrent, v.musicMin, v.musicMax)
                v.callCurrent = moved(v.callCurrent, v.callMin, v.callMax)
                let shown = "Volumen: música \(v.musicCurrent) de \(v.musicMax), llamadas \(v.callCurrent) de \(v.callMax)."
                QCSDKCmdCreator.setVolume(v) { ok, _, _ in self.finish(ok ? shown : nil) }
            }
        case .restart: mode(.restart, "Los lentes se están reiniciando.")
        case .videoInfo:
            QCSDKCmdCreator.getVideoInfoSuccess({ angle, duration in self.finish("Ángulo \(angle) · Duración \(duration)") }, fail: fail)
        case .audioInfo:
            QCSDKCmdCreator.getAudioInfoSuccess({ angle, duration in self.finish("Dirección \(angle) · Duración \(duration)") }, fail: fail)
        }
    }
}
#endif

extension UneloraGlasses {
    @MainActor func execute(_ action: LensAction) async throws -> String {
        #if targetEnvironment(simulator)
        throw GlassesCameraError.noGlasses
        #else
        try await connectIfNeeded()
        try Task.checkCancellation()
        return try await withCheckedThrowingContinuation { continuation in
            let reply = LensReply(continuation)
            Task {
                try? await Task.sleep(for: .seconds(9))
                reply.finish(nil)
            }
            reply.send(action)
        }
        #endif
    }
}
