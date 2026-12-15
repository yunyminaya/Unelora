// Unelora's own support for the Unelora smart glasses, with no companion app.
// Photos and video recording use the glasses' Bluetooth control channel;
// voice uses the iPhone's Walkie microphone/speaker and the glasses' Bluetooth
// audio route.
import CompanionCore
import Foundation
import Combine
import UIKit

#if !targetEnvironment(simulator)
import CoreBluetooth
import QCSDK

/// Owns the BLE connection to the Unelora glasses and asks them for photos.
@MainActor
final class UneloraGlasses: NSObject, ObservableObject {
    static let shared = UneloraGlasses()

    @Published private(set) var isConnected = false
    @Published private(set) var connectedName: String?
    @Published private(set) var batteryLevel: Int?
    @Published private(set) var isRecording = false

    private static let knownServices: [CBUUID] = {
        var ids = GlassesMatch.serviceIDs
        ids.append(contentsOf: [QCSDKSERVERUUID1, QCSDKSERVERUUID2])
        var seen = Set<String>()
        return ids.filter { seen.insert($0.uppercased()).inserted }.map { CBUUID(string: $0) }
    }()
    private static let lastGlassesKey = "unelora.glasses.lastPeripheral"

    private var connection: Task<Void, Error>?
    private var attaching: UUID?
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var scanContinuation: CheckedContinuation<CBPeripheral, Error>?
    private var scanTimeout: Task<Void, Never>?
    private var nearby: [String: Int] = [:]
    private var connectContinuation: CheckedContinuation<Void, Error>?
    private var connectTimeout: Task<Void, Never>?
    private var attachContinuation: CheckedContinuation<Void, Error>?
    private var photoContinuation: CheckedContinuation<Data, Error>?
    private var photoTimeout: Task<Void, Never>?
    private var photoRequest: UUID?
    /// A photo asked for too late to use; it must not pass for one taken with the button.
    private var latePhotoUntil = Date.distantPast
    /// Gets each photo the person takes with the glasses' own button.
    var onButtonPhoto: ((Data) -> Void)?

    private override init() {
        super.init()
    }

    // MARK: - Public API

    /// Connects to the nearest Unelora glasses. Safe to call repeatedly.
    func connectIfNeeded() async throws {
        if isConnected, peripheral != nil { return }
        if let connection { return try await connection.value }
        let attempt = Task { try await self.establishConnection() }
        connection = attempt
        defer { connection = nil }
        try await attempt.value
    }

    /// Connects ahead of time, only for someone who already uses glasses with this phone.
    func connectIfKnown() {
        guard !isConnected, UserDefaults.standard.string(forKey: Self.lastGlassesKey) != nil else { return }
        Task { try? await connectIfNeeded() }
    }

    func refreshBattery() {
        guard isConnected, let id = peripheral?.identifier else { return }
        batteryLevel = nil
        QCSDKCmdCreator.getDeviceBattery({ level, _ in
            DispatchQueue.main.async {
                guard self.peripheral?.identifier == id, (0...100).contains(level) else { return }
                self.batteryLevel = level
            }
        }, fail: {})
    }

    private func establishConnection() async throws {
        if central == nil {
            central = CBCentralManager(delegate: self, queue: .main, options: nil)
        }
        try await ensurePoweredOn()
        let candidate: CBPeripheral
        if let remembered = rememberedGlasses() {
            candidate = remembered
        } else if let existing = central?.retrieveConnectedPeripherals(withServices: Self.knownServices).first {
            candidate = existing
        } else {
            candidate = try await findGlasses()
        }
        peripheral = candidate
        do {
            if candidate.state != .connected { try await connect(peripheral: candidate) }
            try await attach(peripheral: candidate)
        } catch {
            resetConnection()
            central?.cancelPeripheralConnection(candidate)
            throw error
        }
    }

    /// Takes one photo with the glasses camera and returns JPEG bytes. The timeout includes connecting.
    func capturePhoto(timeout: TimeInterval = 30) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            self.finishPhotoIfPending(.failure(GlassesCameraError.timeout))
            self.photoContinuation = continuation
            let id = UUID()
            self.photoRequest = id
            self.photoTimeout?.cancel()
            self.photoTimeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                guard !Task.isCancelled else { return }
                DispatchQueue.main.async {
                    guard let self, self.photoRequest == id else { return }
                    self.latePhotoUntil = Date().addingTimeInterval(30)
                    self.finishPhoto(.failure(GlassesCameraError.timeout))
                }
            }
            Task {
                do {
                    try await self.connectIfNeeded()
                    self.requestAiPhoto(id, attempt: 0)
                } catch {
                    self.failPhoto(id, error)
                }
            }
        }
    }

    func startVideoRecording() async throws {
        try await connectIfNeeded()
        try await setDeviceMode(rawValue: 2)
        await MainActor.run { self.isRecording = true }
    }

    func stopVideoRecording() async throws {
        try await connectIfNeeded()
        try await setDeviceMode(rawValue: 3)
        await MainActor.run { self.isRecording = false }
    }

    private func setDeviceMode(rawValue: Int) async throws {
        guard let mode = QCOperatorDeviceMode(rawValue: rawValue) else {
            throw GlassesCameraError.noGlasses
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            QCSDKCmdCreator.setDeviceMode(mode, success: {
                DispatchQueue.main.async { continuation.resume() }
            }, fail: { _ in
                DispatchQueue.main.async { continuation.resume(throwing: GlassesCameraError.noGlasses) }
            })
        }
    }

    func disconnect() {
        if let peripheral, let central {
            central.cancelPeripheralConnection(peripheral)
        }
        finishPhoto(.failure(GlassesCameraError.noGlasses))
        resetConnection()
    }

    // MARK: - Connection helpers

    private func ensurePoweredOn() async throws {
        let deadline = Date().addingTimeInterval(8)
        while central?.state != .poweredOn {
            if central?.state == .poweredOff { throw GlassesCameraError.bluetoothOff }
            if central?.state == .unauthorized { throw GlassesCameraError.bluetoothDenied }
            if Date() > deadline { throw GlassesCameraError.noGlasses }
            try? await Task.sleep(nanoseconds: 150_000_000)
        }
    }

    /// The glasses this phone last attached to, when iOS still holds a connection to them.
    private func rememberedGlasses() -> CBPeripheral? {
        guard let raw = UserDefaults.standard.string(forKey: Self.lastGlassesKey),
              let id = UUID(uuidString: raw),
              let known = central?.retrievePeripherals(withIdentifiers: [id]).first else { return nil }
        let connected = central?.retrieveConnectedPeripherals(withServices: Self.knownServices) ?? []
        return connected.contains { $0.identifier == id } ? known : nil
    }

    private func findGlasses() async throws -> CBPeripheral {
        try await withCheckedThrowingContinuation { continuation in
            self.scanContinuation = continuation
            self.nearby = [:]
            self.central?.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
            self.scanTimeout?.cancel()
            self.scanTimeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 14_000_000_000)
                guard !Task.isCancelled else { return }
                DispatchQueue.main.async { self?.finishScan(with: nil) }
            }
        }
    }

    private func finishScan(with peripheral: CBPeripheral?) {
        guard let continuation = scanContinuation else { return }
        scanContinuation = nil
        scanTimeout?.cancel()
        scanTimeout = nil
        central?.stopScan()
        if let peripheral {
            continuation.resume(returning: peripheral)
        } else if nearby.isEmpty {
            continuation.resume(throwing: GlassesCameraError.noGlasses)
        } else {
            continuation.resume(throwing: GlassesCameraError.notRecognized(nearby: GlassesMatch.nearbySummary(nearby)))
        }
    }

    private func connect(peripheral: CBPeripheral) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            self.connectContinuation = continuation
            self.central?.connect(peripheral, options: nil)
            self.connectTimeout?.cancel()
            self.connectTimeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 12_000_000_000)
                guard !Task.isCancelled else { return }
                DispatchQueue.main.async {
                    if let cont = self?.connectContinuation {
                        self?.connectContinuation = nil
                        self?.central?.cancelPeripheralConnection(peripheral)
                        cont.resume(throwing: GlassesCameraError.noGlasses)
                    }
                }
            }
        }
    }

    private func attach(peripheral: CBPeripheral) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let attempt = UUID()
            attaching = attempt
            self.attachContinuation = continuation
            Task { [weak self] in
                do { try await Task.sleep(for: .seconds(12)) } catch { return }
                guard let self, self.attaching == attempt else { return }
                self.resetConnection()
            }
            let manager = QCSDKManager.shareInstance()
            manager.delegate = self
            manager.add(peripheral) { [weak self] success in
                DispatchQueue.main.async {
                    guard let self, self.attaching == attempt else { return }
                    self.attaching = nil
                    let cont = self.attachContinuation
                    self.attachContinuation = nil
                    if success {
                        self.peripheral = peripheral
                        self.connectedName = peripheral.name
                        UserDefaults.standard.set(peripheral.identifier.uuidString, forKey: Self.lastGlassesKey)
                        self.isConnected = true
                        cont?.resume()
                    } else {
                        cont?.resume(throwing: GlassesCameraError.noGlasses)
                    }
                }
            }
        }
    }

    private func resetConnection() {
        attaching = nil
        batteryLevel = nil
        isRecording = false
        peripheral = nil
        connectedName = nil
        isConnected = false
        if let cont = attachContinuation {
            attachContinuation = nil
            cont.resume(throwing: GlassesCameraError.noGlasses)
        }
        if let cont = connectContinuation {
            connectContinuation = nil
            cont.resume(throwing: GlassesCameraError.noGlasses)
        }
    }

    // MARK: - Photo capture

    private func failPhoto(_ id: UUID, _ error: Error) {
        guard photoRequest == id else { return }
        finishPhoto(.failure(error))
    }

    private func requestAiPhoto(_ id: UUID, attempt: Int) {
        guard photoRequest == id else { return }
        // QCOperatorDeviceMode.aiPhoto == 6; speechRecognitionStop == 11.
        guard let mode = QCOperatorDeviceMode(rawValue: 6) else {
            failPhoto(id, GlassesCameraError.noGlasses)
            return
        }
        QCSDKCmdCreator.setDeviceMode(mode, success: {
            // The photo arrives asynchronously through didReceiveAIChatImageData.
        }, fail: { _ in
            guard attempt == 0 else {
                DispatchQueue.main.async { self.failPhoto(id, GlassesCameraError.noGlasses) }
                return
            }
            if let stop = QCOperatorDeviceMode(rawValue: 11) {
                QCSDKCmdCreator.setDeviceMode(stop, success: {}, fail: { _ in })
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                self.requestAiPhoto(id, attempt: 1)
            }
        })
    }

    private func finishPhotoIfPending(_ result: Result<Data, Error>) {
        if photoContinuation != nil { finishPhoto(result) }
    }

    private func finishPhoto(_ result: Result<Data, Error>) {
        guard let continuation = photoContinuation else { return }
        photoContinuation = nil
        photoRequest = nil
        photoTimeout?.cancel()
        photoTimeout = nil
        switch result {
        case let .success(data):
            continuation.resume(returning: data)
        case let .failure(error):
            continuation.resume(throwing: error)
        }
    }

    private static func looksLikeGlasses(name: String?, advertisement: [String: Any]) -> Bool {
        let services = (advertisement[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []).map(\.uuidString)
        let known = Set(knownServices.map { $0.uuidString.uppercased() })
        if services.contains(where: { known.contains($0.uppercased()) }) { return true }
        return GlassesMatch.isGlasses(name: name, services: services)
    }
}

extension UneloraGlasses: @preconcurrency CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state != .poweredOn {
            finishScan(with: nil)
            resetConnection()
            finishPhoto(.failure(GlassesCameraError.noGlasses))
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name
        guard scanContinuation != nil else { return }
        if let name, !name.isEmpty { nearby[name] = max(nearby[name] ?? Int.min, RSSI.intValue) }
        guard Self.looksLikeGlasses(name: name, advertisement: advertisementData) else { return }
        finishScan(with: peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard self.peripheral === peripheral else { return }
        connectTimeout?.cancel()
        connectTimeout = nil
        guard let continuation = connectContinuation else { return }
        connectContinuation = nil
        continuation.resume()
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard self.peripheral === peripheral else { return }
        connectTimeout?.cancel()
        connectTimeout = nil
        guard let continuation = connectContinuation else { return }
        connectContinuation = nil
        continuation.resume(throwing: GlassesCameraError.noGlasses)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard self.peripheral === peripheral else { return }
        resetConnection()
        finishPhoto(.failure(GlassesCameraError.noGlasses))
    }
}

extension UneloraGlasses: QCSDKManagerDelegate {
    nonisolated func didReceiveAIChatImageData(_ imageData: Data) {
        let jpeg: Data
        if let image = UIImage(data: imageData), let converted = image.jpegData(compressionQuality: 0.85) {
            jpeg = converted
        } else {
            jpeg = imageData
        }
        DispatchQueue.main.async {
            if self.photoContinuation != nil {
                self.finishPhoto(.success(jpeg))
            } else if Date() < self.latePhotoUntil {
                self.latePhotoUntil = .distantPast
            } else {
                self.onButtonPhoto?(jpeg)
            }
        }
    }

    nonisolated func didUpdateBatteryLevel(_ battery: Int, charging: Bool) {
        DispatchQueue.main.async { if self.isConnected, (0...100).contains(battery) { self.batteryLevel = battery } }
    }
}

#else

/// Simulator builds have no glasses SDK slice; the real integration is
/// compiled for iPhone only.
final class UneloraGlasses: ObservableObject {
    static let shared = UneloraGlasses()
    @Published private(set) var isConnected = false
    @Published private(set) var connectedName: String?
    @Published private(set) var batteryLevel: Int?
    @Published private(set) var isRecording = false

    func connectIfNeeded() async throws { throw GlassesCameraError.noGlasses }
    func capturePhoto(timeout: TimeInterval = 30) async throws -> Data { throw GlassesCameraError.noGlasses }
    var onButtonPhoto: ((Data) -> Void)?
    func startVideoRecording() async throws { throw GlassesCameraError.noGlasses }
    func stopVideoRecording() async throws { throw GlassesCameraError.noGlasses }
    func refreshBattery() {}
    func connectIfKnown() {}
    func disconnect() {}
}

#endif
