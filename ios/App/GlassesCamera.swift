import Foundation
import Combine
import UIKit

enum GlassesCameraError: LocalizedError {
    case bluetoothOff, bluetoothDenied
    case commandFailed
    case noGlasses
    case notRecognized(nearby: String)
    case registrationStarted
    case permissionDenied
    case timeout

    var errorDescription: String? {
        switch self {
        case .bluetoothOff:
            return "Activa Bluetooth en Ajustes y vuelve a conectar."
        case .bluetoothDenied:
            return "Permite a Unelora usar Bluetooth en Ajustes → Privacidad y seguridad → Bluetooth."
        case .commandFailed:
            return "Los lentes no confirmaron la orden. Comprueba su estado antes de repetirla."
        case .noGlasses:
            return "No encontré las gafas de Unelora. Enciéndelas y acerca el teléfono."
        case let .notRecognized(nearby):
            return "No reconocí las gafas. Aparatos Bluetooth cerca: \(nearby). Dime cuál es el de tus gafas."
        case .registrationStarted:
            return "Acerca el teléfono a las gafas de Unelora y confirma la conexión."
        case .permissionDenied:
            return "Las gafas de Unelora no dieron permiso de cámara."
        case .timeout:
            return "Las gafas de Unelora no enviaron la foto. Revisa que estén encendidas y conectadas."
        }
    }
}

@MainActor
final class GlassesCamera: ObservableObject {
    @Published private(set) var isRegistered = false
    @Published private(set) var registrationState = "unregistered"
    @Published private(set) var streaming = false
    @Published private(set) var latestFrame: Data?
    var onPreview: ((UIImage) -> Void)?

    func register() async throws {
        try await UneloraGlasses.shared.connectIfNeeded()
        isRegistered = true
        registrationState = "registered"
    }

    func beginStreaming() async throws {
        try await UneloraGlasses.shared.connectIfNeeded()
        isRegistered = true
        registrationState = "registered"
        streaming = true
    }

    func endStreaming() {
        streaming = false
    }

    func startRecording() async throws {
        try await UneloraGlasses.shared.startVideoRecording()
    }

    func stopRecording() async throws {
        try await UneloraGlasses.shared.stopVideoRecording()
    }

    func captureFrame(timeout: TimeInterval = 25) async throws -> Data {
        let data = try await UneloraGlasses.shared.capturePhoto(timeout: max(timeout, 30))
        isRegistered = true
        registrationState = "registered"
        latestFrame = data
        if let image = UIImage(data: data) { onPreview?(image) }
        return data
    }
}
