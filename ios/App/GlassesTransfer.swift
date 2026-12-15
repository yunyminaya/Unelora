// Brings the photos, videos and audio kept in the glasses to the iPhone. Bluetooth only turns the glasses' Wi-Fi on;
// the files come over that network.
import CompanionCore
import Foundation
import NetworkExtension
import Photos
import UIKit

@MainActor
final class GlassesTransfer: ObservableObject {
    /// One for the app, so closing and reopening the sheet cannot start a second copy over the same Wi-Fi.
    static let shared = GlassesTransfer()

    enum Failure: LocalizedError {
        case noWiFi, notJoined, noList, photosDenied, newFiles

        var errorDescription: String? {
            switch self {
            case .noWiFi: "Los lentes no encendieron su Wi-Fi. Comprueba que tengan batería y que no estén grabando."
            case .notJoined: "El iPhone no pudo conectarse al Wi-Fi de los lentes. Acepta el aviso de conexión y mantenlos cerca."
            case .noList: "El iPhone se conectó, pero los lentes no entregaron la lista de archivos."
            case .photosDenied: "Permite a Unelora añadir fotos en Ajustes → Privacidad y seguridad → Fotos."
            case .newFiles: "Los lentes tienen archivos que no están en el iPhone. No borré nada. Toca Bajar al iPhone otra vez."
            }
        }
    }

    @Published private(set) var running = false
    @Published private(set) var status: String?
    /// Every file listed is already on the iPhone, so deleting them from the glasses loses nothing.
    @Published private(set) var everythingSaved = false
    @Published private(set) var keptFiles: [URL] = []

    private static let savedKey = "unelora.glasses.savedFiles"
    private static let folder = URL.applicationSupportDirectory.appending(path: "Glasses", directoryHint: .isDirectory)

    private var copied = 0

    private init() { loadKeptFiles() }

    func start() async {
        guard !running else { return }
        running = true
        everythingSaved = false
        UIApplication.shared.isIdleTimerDisabled = true
        defer {
            running = false
            UIApplication.shared.isIdleTimerDisabled = false
            loadKeptFiles()
        }
        do { status = try await transfer() } catch { status = error.localizedDescription }
    }

    private func loadKeptFiles() {
        let found = (try? FileManager.default.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: nil)) ?? []
        keptFiles = found.sorted { $0.lastPathComponent > $1.lastPathComponent }
    }

    private func transfer() async throws -> String {
        let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard access == .authorized || access == .limited else { throw Failure.photosDenied }
        status = "Encendiendo el Wi-Fi de los lentes…"
        let network = try await UneloraGlasses.shared.openTransferWiFi()
        do {
            let result = try await copyFiles(from: network)
            await close(network)
            return result
        } catch {
            await close(network)
            throw error
        }
    }

    private func close(_ network: GlassesNetwork) async {
        NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: network.ssid)
        await UneloraGlasses.shared.closeTransferWiFi()
    }

    private func copyFiles(from network: GlassesNetwork) async throws -> String {
        status = "Conectando el iPhone a los lentes…"
        let setup = URLSessionConfiguration.ephemeral
        setup.allowsCellularAccess = false
        setup.timeoutIntervalForRequest = 20
        let web = URLSession(configuration: setup)
        defer { web.invalidateAndCancel() }

        let (host, files) = try await join(network, web: web)
        guard !files.isEmpty else { return "Los lentes no tienen archivos." }
        var saved = GlassesMedia.stillThere(Set(UserDefaults.standard.stringArray(forKey: Self.savedKey) ?? []), in: files)
        let fresh = files.filter { !saved.contains($0.name) }
        var failed = 0
        for (index, file) in fresh.enumerated() {
            status = "Bajando \(index + 1) de \(fresh.count)…"
            do {
                try await bring(file, host: host, web: web)
                saved.insert(file.name)
                UserDefaults.standard.set(Array(saved), forKey: Self.savedKey)
            } catch { failed += 1 }
        }
        copied = files.count
        everythingSaved = failed == 0
        if fresh.isEmpty { return "Ya tenías los \(files.count) archivos en el iPhone." }
        let done = "Bajé \(fresh.count - failed) de \(fresh.count) archivos. Las fotos y los videos están en Fotos."
        return failed == 0 ? done : done + " Toca otra vez para reintentar los que faltan."
    }

    /// The vendor's own sample says the glasses may report a wrong password and then uses this fixed one.
    private static let vendorPassword = "123456789"
    private static let usualHosts = ["192.168.43.1", "192.168.4.1", "192.168.31.1", "192.168.49.1"]

    private func join(_ network: GlassesNetwork, web: URLSession) async throws -> (String, [GlassesMedia.File]) {
        var joined = false
        var passwords = [Self.vendorPassword, network.password].filter { $0.count >= 8 }
        if passwords.count == 2, passwords[0] == passwords[1] { passwords.removeLast() }
        for password in passwords {
            let wifi = NEHotspotConfiguration(ssid: network.ssid, passphrase: password, isWEP: false)
            wifi.joinOnce = true
            do {
                try await NEHotspotConfigurationManager.shared.apply(wifi)
            } catch let error as NSError where error.domain == NEHotspotConfigurationErrorDomain
                && error.code == NEHotspotConfigurationError.alreadyAssociated.rawValue {
            } catch let error as NSError where error.domain == NEHotspotConfigurationErrorDomain
                && error.code == NEHotspotConfigurationError.userDenied.rawValue {
                throw Failure.notJoined
            } catch { continue }
            joined = true
            // iOS reports success before the network is usable, and even when the password was wrong.
            for _ in 0..<4 {
                try await Task.sleep(for: .seconds(3))
                if let found = await firstList(hosts: Set([network.host] + Self.usualHosts), web: web) { return found }
            }
            NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: network.ssid)
        }
        throw joined ? Failure.noList : Failure.notJoined
    }

    private func firstList(hosts: Set<String>, web: URLSession) async -> (String, [GlassesMedia.File])? {
        await withTaskGroup(of: (String, [GlassesMedia.File])?.self) { group in
            for host in hosts { group.addTask { await Self.list(host: host, web: web).map { (host, $0) } } }
            for await found in group {
                if let found {
                    group.cancelAll()
                    return found
                }
            }
            return nil
        }
    }

    private nonisolated static func list(host: String, web: URLSession) async -> [GlassesMedia.File]? {
        guard let url = GlassesMedia.url(host: host, file: GlassesMedia.manifestName) else { return nil }
        guard let (data, response) = try? await web.data(for: URLRequest(url: url, timeoutInterval: 3)),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return GlassesMedia.files(manifest: String(decoding: data, as: UTF8.self))
    }

    private func bring(_ file: GlassesMedia.File, host: String, web: URLSession) async throws {
        guard let url = GlassesMedia.url(host: host, file: file.name) else { throw Failure.noList }
        let (temporary, response) = try await web.download(from: url)
        defer { try? FileManager.default.removeItem(at: temporary) }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure.noList }
        let size = try temporary.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size > 0, response.expectedContentLength < 0 || Int64(size) == response.expectedContentLength else { throw Failure.noList }
        try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        let kept = Self.folder.appending(path: file.name)
        try? FileManager.default.removeItem(at: kept)
        try FileManager.default.moveItem(at: temporary, to: kept)
        guard file.kind != .audio else { return }
        let type: PHAssetResourceType = file.kind == .photo ? .photo : .video
        // A format Photos refuses stays in the app's folder, where it can still be shared.
        guard (try? await PHPhotoLibrary.shared().performChanges({
            PHAssetCreationRequest.forAsset().addResource(with: type, fileURL: kept, options: nil)
        })) != nil else { return }
        try? FileManager.default.removeItem(at: kept)
    }

    func deleteFromGlasses() async {
        guard everythingSaved, !running else { return }
        running = true
        defer { running = false }
        do {
            let onGlasses = try await UneloraGlasses.shared.mediaCount()
            guard GlassesMedia.safeToDelete(copied: copied, onGlasses: onGlasses) else {
                everythingSaved = false
                throw Failure.newFiles
            }
            try await UneloraGlasses.shared.deleteAllMedia()
            everythingSaved = false
            UserDefaults.standard.removeObject(forKey: Self.savedKey)
            status = "Borré los archivos de los lentes."
        } catch { status = error.localizedDescription }
    }
}

struct GlassesNetwork {
    let ssid: String
    let password: String
    let host: String
}

#if targetEnvironment(simulator)
extension UneloraGlasses {
    func openTransferWiFi() async throws -> GlassesNetwork { throw GlassesCameraError.noGlasses }
    func closeTransferWiFi() async {}
    func deleteAllMedia() async throws { throw GlassesCameraError.noGlasses }
    func mediaCount() async throws -> Int { throw GlassesCameraError.noGlasses }
}
#else
import QCSDK

extension UneloraGlasses {
    /// The SDK sometimes never calls back, so every question to it has a limit.
    private func ask<T: Sendable>(
        _ seconds: Double, _ question: @escaping (@escaping @Sendable (Result<T, Error>) -> Void) -> Void
    ) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            let once = OnceFlag()
            let finish: @Sendable (Result<T, Error>) -> Void = { if once.claim() { continuation.resume(with: $0) } }
            Task {
                try? await Task.sleep(for: .seconds(seconds))
                finish(.failure(GlassesCameraError.commandFailed))
            }
            question(finish)
        }
    }

    func openTransferWiFi() async throws -> GlassesNetwork {
        try await connectIfNeeded()
        let credentials: [String]
        do {
            credentials = try await ask(20) { finish in
                QCSDKCmdCreator.openWifi(with: .transfer, success: { ssid, password in finish(.success([ssid, password])) },
                                         fail: { _ in finish(.failure(GlassesTransfer.Failure.noWiFi)) })
            }
        } catch { throw GlassesTransfer.Failure.noWiFi }
        guard !credentials[0].isEmpty else { throw GlassesTransfer.Failure.noWiFi }
        for _ in 0..<10 {
            let host: String? = try? await ask(5) { finish in
                QCSDKCmdCreator.getDeviceWifiIPSuccess({ finish(.success($0 ?? "")) },
                                                       failed: { finish(.failure(GlassesCameraError.commandFailed)) })
            }
            if let host, !host.isEmpty { return GlassesNetwork(ssid: credentials[0], password: credentials[1], host: host) }
            try await Task.sleep(for: .seconds(2))
        }
        return GlassesNetwork(ssid: credentials[0], password: credentials[1], host: "")
    }

    func closeTransferWiFi() async {
        let _: Bool? = try? await ask(5) { finish in
            QCSDKCmdCreator.setDeviceMode(.transferStop, success: { finish(.success(true)) },
                                          fail: { _ in finish(.failure(GlassesCameraError.commandFailed)) })
        }
    }

    func mediaCount() async throws -> Int {
        try await connectIfNeeded()
        return try await ask(10) { finish in
            QCSDKCmdCreator.getDeviceMedia({ photos, videos, audio, _ in finish(.success(photos + videos + audio)) },
                                           fail: { finish(.failure(GlassesCameraError.commandFailed)) })
        }
    }

    func deleteAllMedia() async throws {
        try await connectIfNeeded()
        let _: Bool = try await ask(15) { finish in
            QCSDKCmdCreator.deleleteAllMediasSuccess({ finish(.success(true)) },
                                                    fail: { finish(.failure(GlassesCameraError.commandFailed)) })
        }
    }
}
#endif
