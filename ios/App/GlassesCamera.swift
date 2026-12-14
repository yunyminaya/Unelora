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
    @Published private(set) var latestFrame: Data?
    var onPreview: ((UIImage) -> Void)?

    private var session: DeviceSession?
    private var camera: Camera?
    private var stream: MWDATCamera.Stream?
    private var tokens: [any AnyListenerToken] = []
    private var registrationTask: Task<Void, Never>?
    private var wantsStreaming = false
    private var lastPreviewAt = Date.distantPast
    private(set) var lastError: Error?

    init() {
        try? Wearables.configure()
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
                    if self.wantsStreaming, self.stream == nil { try? self.startStream() }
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
        if stream == nil { try startStream() }
    }

    func endStreaming() {
        wantsStreaming = false
        stopStream()
    }

    func captureFrame(timeout: TimeInterval = 25) async throws -> Data {
        let wearables = Wearables.shared
        if wearables.registrationState == .registered { isRegistered = true }
        if !isRegistered {
            try await Wearables.shared.startRegistration()
            throw GlassesCameraError.registrationStarted
        }
        latestFrame = nil
        try startStream()
        defer {
            wantsStreaming = false
            stopStream()
        }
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
        let session = try wearables.createSession(deviceSelector: selector)
        self.session = session
        tokens.append(session.errorPublisher.listen { [weak self] (_: DeviceSessionError) in
            Task { @MainActor [weak self] in self?.handleStreamFailure() }
        })
        try session.start()
        Task { @MainActor [weak self] in
            for await state in session.stateStream() {
                guard let self else { return }
                if state == .started {
                    await self.attachCamera(session: session)
                    return
                }
            }
        }
    }

    private func attachCamera(session: DeviceSession) async {
        do {
            var status = try await Wearables.shared.checkPermissionStatus(.camera)
            if status != .granted {
                status = try await Wearables.shared.requestPermission(.camera)
            }
            guard status == .granted else { throw GlassesCameraError.permissionDenied }
            guard let added = try session.addCamera(config: StreamConfiguration(videoCodec: .raw, resolution: .high, frameRate: 30)) else {
                throw GlassesCameraError.noGlasses
            }
            camera = added
            let stream = added.stream
            self.stream = stream
            tokens.append(stream.videoFramePublisher.listen { [weak self] (frame: VideoFrame) in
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
            tokens.append(stream.errorPublisher.listen { [weak self] (_: StreamError) in
                Task { @MainActor [weak self] in self?.handleStreamFailure() }
            })
            stream.start()
            streaming = true
        } catch {
            lastError = error
            handleStreamFailure()
        }
    }

    private func handleStreamFailure() {
        latestFrame = nil
        streaming = false
        guard wantsStreaming else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard let self, self.wantsStreaming, self.stream == nil else { return }
            self.cleanup()
            try? self.startStream()
        }
    }

    private func cleanup() {
        tokens.removeAll()
        stream = nil
        camera = nil
        session = nil
    }

    private func stopStream() {
        streaming = false
        stream?.stop()
        camera?.stop()
        session?.stop()
        cleanup()
    }
}
