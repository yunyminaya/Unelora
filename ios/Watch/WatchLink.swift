import Foundation
import WatchConnectivity

@MainActor
final class WatchLink: NSObject, ObservableObject {
    @Published private(set) var snapshot = WatchSnapshot()
    @Published private(set) var busy = false

    override init() {
        super.init()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-watch-preview") {
            snapshot = WatchSnapshot(
                paired: true,
                agents: [
                    .init(id: "a", name: "Pixel", color: "purple", working: true, lines: [
                        .init(id: "1", mine: true, icon: nil, text: "Revisa mi correo"),
                        .init(id: "2", mine: false, icon: nil, text: "Hay 2 urgentes: la factura de la luz y la reunión del jueves."),
                        .init(id: "3", mine: false, icon: "powerplug", text: "Gmail"),
                        .init(id: "4", mine: false, icon: "phone", text: "Llamada con Pixel · 4:33"),
                        .init(id: "5", mine: false, icon: "photo", text: "factura.png"),
                    ]),
                    .init(id: "b", name: "Forge", color: "orange", working: false),
                ],
                asks: [.init(id: "r", threadId: "t", agent: "Scout", color: "cyan", question: "Publish?", options: ["Allow", "Deny"])]
            )
            return
        }
        #endif
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func run(_ command: WatchCommand) async -> WatchResult {
        guard WCSession.default.isReachable, !busy else { return .failed }
        busy = true
        defer { busy = false }
        return await withCheckedContinuation { continuation in
            WCSession.default.sendMessage(
                WatchWire.encode(command),
                replyHandler: { continuation.resume(returning: WatchWire.decode(WatchResult.self, from: $0) ?? .failed) },
                errorHandler: { _ in continuation.resume(returning: .failed) }
            )
        }
    }

    /// One sentence in the computer's natural voice, through the iPhone; nil when it cannot come.
    func naturalVoice(_ text: String, language: String) async -> Data? {
        guard WCSession.default.isReachable else { return nil }
        return await withCheckedContinuation { continuation in
            WCSession.default.sendMessage(
                WatchWire.encode(WatchCommand.voice(text: text, language: language)),
                replyHandler: { continuation.resume(returning: $0[WatchWire.audioKey] as? Data) },
                errorHandler: { _ in continuation.resume(returning: nil) }
            )
        }
    }

    private func take(_ context: [String: Any]) {
        if let next = WatchWire.decode(WatchSnapshot.self, from: context) { snapshot = next }
    }
}

extension WatchLink: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        let context = session.receivedApplicationContext
        Task { @MainActor in self.take(context) }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
        Task { @MainActor in self.take(context) }
    }
}
