import AVFoundation
import Foundation
import WatchConnectivity

@MainActor
final class WatchLink: NSObject, ObservableObject {
    @Published private(set) var snapshot = WatchSnapshot()
    @Published private(set) var busy = false
    @Published private(set) var heard: WatchSpoken?
    private let voice = AVSpeechSynthesizer()

    override init() {
        super.init()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-watch-preview") {
            snapshot = WatchSnapshot(
                paired: true,
                agents: [.init(id: "a", name: "Pixel", color: "purple", working: true), .init(id: "b", name: "Forge", color: "orange", working: false)],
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
        voice.stopSpeaking(at: .immediate)
        heard = nil
        defer { busy = false }
        return await withCheckedContinuation { continuation in
            WCSession.default.sendMessage(
                WatchWire.encode(command),
                replyHandler: { continuation.resume(returning: WatchWire.decode(WatchResult.self, from: $0) ?? .failed) },
                errorHandler: { _ in continuation.resume(returning: .failed) }
            )
        }
    }

    private func say(_ spoken: WatchSpoken) {
        heard = spoken
        let audio = AVAudioSession.sharedInstance()
        try? audio.setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
        try? audio.setActive(true)
        let utterance = AVSpeechUtterance(string: spoken.text)
        utterance.voice = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())
        voice.stopSpeaking(at: .immediate)
        voice.speak(utterance)
    }

    private func take(_ context: [String: Any]) {
        if let next = WatchWire.decode(WatchSnapshot.self, from: context) { snapshot = next }
    }
}

extension WatchLink: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard let spoken = WatchWire.decode(WatchSpoken.self, from: message) else { return }
        Task { @MainActor in self.say(spoken) }
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        let context = session.receivedApplicationContext
        Task { @MainActor in self.take(context) }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
        Task { @MainActor in self.take(context) }
    }
}
