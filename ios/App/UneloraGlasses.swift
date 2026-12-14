// Direct support for the Unelora smart glasses, without a companion app.
// The glasses expose camera photos over Bluetooth LE through their vendor SDK
// (QCSDK). Voice uses the iPhone's own Walkie microphone/speaker and the
// glasses' Bluetooth audio route.
import Foundation
import Combine
import UIKit

#if !targetEnvironment(simulator)
import CoreBluetooth
import QCSDK

/// Owns the BLE connection to the Unelora glasses and asks them for photos.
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

    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var discovered: [UUID: CBPeripheral] = [:]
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
        if central == nil {
            central = CBCentralManager(delegate: self, queue: .main, options: nil)
        }
        try await ensurePoweredOn()
        if let existing = central?.retrieveConnectedPeripherals(withServices: [Self.vendorService]).first {
            try await attach(peripheral: existing)
            return
        }
        let found = try await findGlasses()
        try await connect(peripheral: found)
        try await attach(peripheral: found)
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
            if Date() > deadline { throw GlassesCameraError.noGlasses }
            try? await Task.sleep(nanoseconds: 150_000_000)
        }
    }

    private func findGlasses() async throws -> CBPeripheral {
        try await withCheckedThrowingContinuation { continuation in
            self.scanContinuation = continuation
            self.discovered.removeAll()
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
            self.attachContinuation = continuation
            let manager = QCSDKManager.shareInstance()
            manager.delegate = self
            manager.add(peripheral) { [weak self] success in
                DispatchQueue.main.async {
                    guard let self else { return }
                    let cont = self.attachContinuation
                    self.attachContinuation = nil
                    if success {
                        self.peripheral = peripheral
                        self.connectedName = peripheral.name
                        self.isConnected = true
                        QCSDKCmdCreator.setVoiceWakeup(true) { _, _, _ in }
                        QCSDKCmdCreator.getDeviceBattery({ level, _ in
                            DispatchQueue.main.async { self.batteryLevel = Int(level) }
                        }, fail: {})
                        cont?.resume()
                    } else {
                        cont?.resume(throwing: GlassesCameraError.noGlasses)
                    }
                }
            }
        }
    }

    private func resetConnection() {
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
        if lower.contains("heycyan") || lower.contains("demabon") || lower.contains("glasses") { return true }
        return redactedNamePrefixes.contains { name.hasPrefix($0) }
    }
}

extension UneloraGlasses: CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state != .poweredOn {
            if let cont = scanContinuation {
                scanContinuation = nil
                cont.resume(throwing: GlassesCameraError.noGlasses)
            }
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        guard Self.looksLikeGlasses(name: peripheral.name, advertisement: advertisementData) else { return }
        discovered[peripheral.identifier] = peripheral
        if scanContinuation != nil {
            // Prefer a clear Unelora glasses name when one is advertised.
            let name = peripheral.name?.lowercased() ?? ""
            if name.contains("demabon") || name.contains("heycyan") || discovered.count >= 2 || name.isEmpty {
                finishScan(with: peripheral)
            }
        }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        connectTimeout?.cancel()
        connectTimeout = nil
        guard let continuation = connectContinuation else { return }
        connectContinuation = nil
        continuation.resume()
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        connectTimeout?.cancel()
        connectTimeout = nil
        guard let continuation = connectContinuation else { return }
        connectContinuation = nil
        continuation.resume(throwing: GlassesCameraError.noGlasses)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        resetConnection()
        finishPhoto(.failure(GlassesCameraError.noGlasses))
    }
}

extension UneloraGlasses: QCSDKManagerDelegate {
    func didReceiveAIChatImageData(_ imageData: Data) {
        let jpeg: Data
        if let image = UIImage(data: imageData), let converted = image.jpegData(compressionQuality: 0.85) {
            jpeg = converted
        } else {
            jpeg = imageData
        }
        DispatchQueue.main.async { self.finishPhoto(.success(jpeg)) }
    }

    func didUpdateBatteryLevel(_ battery: Int, charging: Bool) {
        DispatchQueue.main.async { self.batteryLevel = battery }
    }
}

#else

/// Simulator builds have no QCSDK device slice; the real integration is
/// compiled for iPhone only. The camera falls back to Meta when configured.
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
    func disconnect() {}
}

#endif
