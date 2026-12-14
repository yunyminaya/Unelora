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
            return "No encontré las gafas de Unelora. Enciéndelas y acerca el teléfono."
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

    private var session: DeviceSession?
    private var camera: Camera?
    private var stream: MWDATCamera.Stream?
    private var tokens: [any AnyListenerToken] = []
    private var registrationTask: Task<Void, Never>?
    private var wantsStreaming = false
    private var lastPreviewAt = Date.distantPast
    private(set) var lastError: Error?

    /// Meta Wearables needs a real App ID from the developer portal. Until
    /// those credentials are filled in, the app uses the glasses' own
    /// direct glasses protocol (Demabon and compatible models).
    private var metaConfigured: Bool {
        guard let meta = Bundle.main.object(forInfoDictionaryKey: "MWDAT") as? [String: Any],
              let appId = meta["MetaAppID"] as? String,
              !appId.isEmpty,
              !appId.hasPrefix("REPLACE") else { return false }
        return true
    }

    init() {
        if metaConfigured {
            try? Wearables.configure()
            startMonitoringRegistration()
        }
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
        if !metaConfigured {
            try await UneloraGlasses.shared.connectIfNeeded()
            return
        }
        try await Wearables.shared.startRegistration()
    }

    func beginStreaming() async throws {
        if !metaConfigured {
            try await UneloraGlasses.shared.connectIfNeeded()
            wantsStreaming = true
            streaming = true
            return
        }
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
        if !metaConfigured {
            streaming = false
            return
        }
        stopStream()
    }

    func startRecording() async throws {
        guard !metaConfigured else { throw GlassesCameraError.noGlasses }
        try await UneloraGlasses.shared.startVideoRecording()
    }

    func stopRecording() async throws {
        guard !metaConfigured else { throw GlassesCameraError.noGlasses }
        try await UneloraGlasses.shared.stopVideoRecording()
    }

    func captureFrame(timeout: TimeInterval = 25) async throws -> Data {
        if !metaConfigured {
            let data = try await UneloraGlasses.shared.capturePhoto(timeout: max(timeout, 30))
            latestFrame = data
            if let image = UIImage(data: data) { onPreview?(image) }
            return data
        }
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
