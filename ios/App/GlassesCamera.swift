import Foundation
import Combine
import UIKit
import MWDATCore
import MWDATCamera

enum GlassesCameraError: LocalizedError {
    case noGlasses
    case registrationStarted
    case permissionDenied
    case timeout

    var errorDescription: String? {
        switch self {
        case .noGlasses:
            return "No encontré las gafas. Enciéndelas, abre las patillas y acerca el teléfono."
        case .registrationStarted:
            return "Aprueba la conexión en la app Meta AI y toca de nuevo \"Gafas Meta Ray-Ban\"."
        case .permissionDenied:
            return "La app Meta AI no dio permiso de cámara a Unelora."
        case .timeout:
            return "Las gafas no mandaron ninguna imagen. Revisa que estén conectadas y abiertas."
        }
    }
}

@MainActor
final class GlassesCamera: ObservableObject {
    @Published private(set) var isRegistered = false
    @Published private(set) var registrationState = "unregistered"
    @Published private(set) var streaming = false

    private var streamSession: StreamSession?
    private var deviceSelector: AutoDeviceSelector?
    private var tokens: [AnyListenerToken] = []
    @Published private(set) var latestFrame: Data?
    var onPreview: ((UIImage) -> Void)?
    private var registrationTask: Task<Void, Never>?
    private var wantsStreaming = false
    private var lastPreviewAt = Date.distantPast

    init() {
        startMonitoringRegistration()
    }

    private func startMonitoringRegistration() {
        let wearables = Wearables.shared
        switch wearables.registrationState {
        case .registered:
            isRegistered = true
            registrationState = "registered"
        case .registering:
            registrationState = "registering"
        default:
            registrationState = "unregistered"
        }
        registrationTask = Task { @MainActor [weak self] in
            for await state in wearables.registrationStateStream() {
                guard let self else { return }
                switch state {
                case .registered:
                    self.isRegistered = true
                    self.registrationState = "registered"
                case .registering:
                    self.registrationState = "registering"
                default:
                    self.isRegistered = false
                    self.registrationState = "unregistered"
                }
            }
        }
    }

    func register() async throws {
        try await Wearables.shared.startRegistration()
    }

    func beginStreaming() async throws {
        let wearables = Wearables.shared
        if wearables.registrationState == .registered {
            isRegistered = true
        }
        if !isRegistered {
            try await Wearables.shared.startRegistration()
            throw GlassesCameraError.registrationStarted
        }
        wantsStreaming = true
        if streamSession == nil { try startStream() }
    }

    func endStreaming() {
        wantsStreaming = false
        stopStream()
    }

    func captureFrame(timeout: TimeInterval = 25) async throws -> Data {
        let wearables = Wearables.shared
        if wearables.registrationState == .registered {
            isRegistered = true
        }
        if !isRegistered {
            try await Wearables.shared.startRegistration()
            throw GlassesCameraError.registrationStarted
        }

        latestFrame = nil
        try startStream()
        defer { stopStream() }

        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let frame = latestFrame, !frame.isEmpty { return frame }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        throw GlassesCameraError.timeout
    }

    private func startStream() throws {
        stopStream()
        let wearables = Wearables.shared
        let selector = AutoDeviceSelector(wearables: wearables)
        deviceSelector = selector
        let config = StreamSessionConfig(videoCodec: .raw, resolution: .high, frameRate: 30)
        let session = StreamSession(streamSessionConfig: config, deviceSelector: selector)
        streamSession = session
        streaming = true

        tokens.append(session.videoFramePublisher.listen { [weak self] (frame: VideoFrame) in
            Task { @MainActor [weak self] in
                guard let self, let image = frame.makeUIImage(),
                      let data = image.jpegData(compressionQuality: 0.85) else { return }
                self.latestFrame = data
                let now = Date()
                if now.timeIntervalSince(self.lastPreviewAt) >= 0.4 {
                    self.lastPreviewAt = now
                    self.onPreview?(image)
                }
            }
        })
        tokens.append(session.errorPublisher.listen { [weak self] (_: StreamSessionError) in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.latestFrame = nil
                guard self.wantsStreaming else { return }
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard self.wantsStreaming, self.streamSession != nil else { return }
                self.streamSession = nil
                self.tokens.removeAll()
                try? self.startStream()
            }
        })

        Task { [weak self] in
            do {
                let status = try await Wearables.shared.checkPermissionStatus(.camera)
                if status == .granted {
                    await session.start()
                } else {
                    let result = try await Wearables.shared.requestPermission(.camera)
                    if result == .granted {
                        await session.start()
                    } else {
                        self?.lastError = GlassesCameraError.permissionDenied
                    }
                }
            } catch {
                await session.start()
            }
        }
    }

    private(set) var lastError: Error?

    private func stopStream() {
        let session = streamSession
        streamSession = nil
        streaming = false
        tokens.removeAll()
        deviceSelector = nil
        Task { await session?.stop() }
    }
}
