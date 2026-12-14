// Unelora's own support for the Unelora smart glasses, with no companion app.
// Photos and video recording use the glasses' Bluetooth control channel;
// voice uses the iPhone's Walkie microphone/speaker and the glasses' Bluetooth
// audio route.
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

    private static let vendorService = CBUUID(string: "DE5BF728-D711-4E47-AF26-65E3012A5DC7")
    private static let redactedNamePrefixes = [
        "HeyCyan", "Demabon", "X01", "AX0", "CY0", "CY 0", "M02", "M08", "W610", "W61", "A06", "A07", "A08",
        "AG01", "AG1", "AIMB", "AITOPIA", "AR500", "GL01", "L01", "P02", "Q01", "S10", "V03"
    ]

    private var connection: Task<Void, Error>?
    private var attaching: UUID?
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var scanContinuation: CheckedContinuation<CBPeripheral, Error>?
    private var scanTimeout: Task<Void, Never>?
    private var connectContinuation: CheckedContinuation<Void, Error>?
    private var connectTimeout: Task<Void, Never>?
    private var attachContinuation: CheckedContinuation<Void, Error>?
    private var photoContinuation: CheckedContinuation<Data, Error>?
    private var photoTimeout: Task<Void, Never>?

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
        if let existing = central?.retrieveConnectedPeripherals(withServices: [Self.vendorService]).first {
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

    /// Takes one photo with the glasses camera and returns JPEG bytes.
    func capturePhoto(timeout: TimeInterval = 30) async throws -> Data {
        try await connectIfNeeded()
        return try await withCheckedThrowingContinuation { continuation in
            self.finishPhotoIfPending(.failure(GlassesCameraError.timeout))
            self.photoContinuation = continuation
            self.photoTimeout?.cancel()
            self.photoTimeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                guard !Task.isCancelled else { return }
                DispatchQueue.main.async { self?.finishPhoto(.failure(GlassesCameraError.timeout)) }
            }
            self.requestAiPhoto(attempt: 0)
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

    private func findGlasses() async throws -> CBPeripheral {
        try await withCheckedThrowingContinuation { continuation in
            self.scanContinuation = continuation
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
        } else {
            continuation.resume(throwing: GlassesCameraError.noGlasses)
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
                        self.isConnected = true
                        QCSDKCmdCreator.setVoiceWakeup(true) { _, _, _ in }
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

    private func requestAiPhoto(attempt: Int) {
        // QCOperatorDeviceMode.aiPhoto == 6; speechRecognitionStop == 11.
        guard let mode = QCOperatorDeviceMode(rawValue: 6) else {
            finishPhoto(.failure(GlassesCameraError.noGlasses))
            return
        }
        QCSDKCmdCreator.setDeviceMode(mode, success: {
            // The photo arrives asynchronously through didReceiveAIChatImageData.
        }, fail: { _ in
            guard attempt == 0 else {
                DispatchQueue.main.async { self.finishPhoto(.failure(GlassesCameraError.noGlasses)) }
                return
            }
            if let stop = QCOperatorDeviceMode(rawValue: 11) {
                QCSDKCmdCreator.setDeviceMode(stop, success: {}, fail: { _ in })
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                self.requestAiPhoto(attempt: 1)
            }
        })
    }

    private func finishPhotoIfPending(_ result: Result<Data, Error>) {
        if photoContinuation != nil { finishPhoto(result) }
    }

    private func finishPhoto(_ result: Result<Data, Error>) {
        guard let continuation = photoContinuation else { return }
        photoContinuation = nil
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
        if let services = advertisement[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID],
           services.contains(vendorService) { return true }
        guard let name, !name.isEmpty else { return false }
        let lower = name.lowercased()
        if lower.contains("unelora") || lower.contains("heycyan") || lower.contains("demabon") || lower.contains("glasses") { return true }
        return redactedNamePrefixes.contains { name.hasPrefix($0) }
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
        guard scanContinuation != nil, Self.looksLikeGlasses(name: name, advertisement: advertisementData) else { return }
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
        DispatchQueue.main.async { self.finishPhoto(.success(jpeg)) }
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
    func startVideoRecording() async throws { throw GlassesCameraError.noGlasses }
    func stopVideoRecording() async throws { throw GlassesCameraError.noGlasses }
    func refreshBattery() {}
    func disconnect() {}
}

#endif
