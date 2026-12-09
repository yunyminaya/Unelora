import AVFoundation
import Combine
import CompanionCore
import UIKit
import WatchConnectivity

/// The iPhone's end of the Apple Watch app: the watch holds no credential, so every order runs here.
@MainActor
final class WatchRelay: NSObject {
    static let shared = WatchRelay()

    private weak var session: Session?
    private var cancellable: AnyCancellable?
    private var sent: WatchSnapshot?

    func attach(to session: Session) {
        guard WCSession.isSupported(), self.session == nil else { return }
        self.session = session
        cancellable = session.objectWillChange
            .throttle(for: .milliseconds(400), scheduler: RunLoop.main, latest: true)
            .sink { [weak self] _ in self?.publish() }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    private func asks() -> [ChatUpdate] {
        session?.state.updates(detail: .phoneDefault).filter { !$0.answerOptions.isEmpty && $0.card?.requestId != nil } ?? []
    }

    private func snapshot() -> WatchSnapshot {
        guard let session else { return WatchSnapshot() }
        return WatchSnapshot(
            paired: session.connection != nil,
            computers: session.connections.map { .init(id: $0.id, name: $0.name, active: $0.id == session.connection?.id) },
            agents: session.state.bots.map {
                .init(id: $0.id, name: $0.name, color: $0.color, working: $0.busy == true,
                      lines: watchLines(session.state.visibleTranscript(forThread: $0.threadId)).map {
                          .init(id: $0.id, mine: $0.mine, icon: $0.icon, text: $0.text)
                      })
            },
            asks: asks().compactMap { update in
                guard let card = update.card, let requestId = card.requestId else { return nil }
                let question = card.subtitle.isEmpty ? card.title : card.subtitle
                return .init(id: requestId, threadId: update.chat.threadId, agent: update.chat.name,
                             color: update.chat.color, question: String(question.prefix(600)), options: update.answerOptions)
            }
        )
    }

    private func publish() {
        let connection = WCSession.default
        guard connection.activationState == .activated, connection.isWatchAppInstalled else { return }
        let next = snapshot()
        guard next != sent else { return }
        if (try? connection.updateApplicationContext(WatchWire.encode(next))) != nil { sent = next }
    }

    private func ready() async -> Session? {
        guard let session, session.connection != nil else { return nil }
        if session.status != .live { session.connect() }
        for _ in 0..<32 where session.status != .live {
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        return session.status == .live ? session : nil
    }

    private func run(_ command: WatchCommand) async -> WatchResult {
        if case let .useComputer(id) = command {
            guard let session, session.connections.contains(where: { $0.id == id }) else { return .gone }
            session.switchComputer(to: id)
            return await ready() == nil ? .failed : .done(reached: 1, of: 1)
        }
        let background = UIApplication.shared.beginBackgroundTask(withName: "watch.command")
        defer {
            if UIApplication.shared.applicationState == .background { session?.linger() }
            UIApplication.shared.endBackgroundTask(background)
        }
        guard let session = await ready() else { return .failed }
        switch command {
        case let .send(text, agentId):
            guard let bot = session.state.bots.first(where: { $0.id == agentId }) else { return .gone }
            return await deliver(text, to: [bot], in: session)
        case let .sendAll(text):
            return await deliver(text, to: session.state.bots, in: session)
        case let .talk(text, agentId):
            guard let bot = session.state.bots.first(where: { $0.id == agentId }) else { return .gone }
            return await talk(text, to: bot, in: session)
        case .voice:
            return .failed
        case let .answer(requestId, threadId, choice):
            guard let update = asks().first(where: { $0.card?.requestId == requestId && $0.chat.threadId == threadId }),
                  let card = update.card, update.answerOptions.contains(choice) else { return .gone }
            session.actionError = nil
            await session.answer(chat: update.chat, card: card, choice: choice, rememberingPermission: false)
            return session.actionError == nil && session.status != .unauthorized ? .done(reached: 1, of: 1) : .failed
        case .useComputer:
            return .failed
        }
    }

    /// How long a watch turn waits for the answer; past that it lands in the chat.
    private static let talkPatience: TimeInterval = 120

    private func talk(_ text: String, to bot: Bot, in session: Session) async -> WatchResult {
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(WatchWire.textLimit))
        guard !words.isEmpty else { return .failed }
        let baseline = Set(session.state.transcript(forThread: bot.threadId).map(\.id))
        guard await session.send(text: words, attachments: [], to: .bot(bot)) else { return .failed }
        let started = Date()
        while Date().timeIntervalSince(started) < Self.talkPatience {
            try? await Task.sleep(nanoseconds: 500_000_000)
            let busy = session.state.bot(forThread: bot.threadId)?.currentTaskBusy == true
            if let answer = Walkie.settledReply(transcript: session.state.transcript(forThread: bot.threadId), baseline: baseline, busy: busy) {
                return .reply(text: String(Walkie.speakable(answer).prefix(WatchWire.textLimit)))
            }
        }
        return .done(reached: 1, of: 1)
    }

    /// The ElevenLabs voice, made by the server with its key, for one sentence, as AAC small enough for one watch reply; nil and the watch speaks it itself.
    private func voice(_ text: String, language: String) async -> Data? {
        let voiceId = UserDefaults.standard.string(forKey: WalkieVoicePrefs.voiceId) ?? ElevenLabs.defaultVoiceId
        guard let session = await ready(),
              let mp3 = try? await session.liveRelayClient?.speech(text: text, voiceId: voiceId),
              let pcm = NaturalVoiceLanguage.decodedMP3(mp3) else { return nil }
        for bitRate in [64_000, 48_000, 32_000] {
            if let aac = Self.aac(pcm, bitRate: bitRate), aac.count <= WatchWire.audioLimit { return aac }
        }
        return nil
    }

    private static func aac(_ pcm: AVAudioPCMBuffer, bitRate: Int) -> Data? {
        let url = FileManager.default.temporaryDirectory.appending(path: "watch-voice-\(UUID().uuidString).m4a")
        defer { try? FileManager.default.removeItem(at: url) }
        do {
            let file = try AVAudioFile(forWriting: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: pcm.format.sampleRate,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: bitRate,
            ])
            try file.write(from: pcm)
        } catch { return nil }
        return try? Data(contentsOf: url)
    }

    private func deliver(_ text: String, to bots: [Bot], in session: Session) async -> WatchResult {
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(WatchWire.textLimit))
        guard !words.isEmpty, !bots.isEmpty else { return .failed }
        var reached = 0
        for bot in bots where await session.send(text: words, attachments: [], to: .bot(bot)) { reached += 1 }
        return reached == 0 ? .failed : .done(reached: reached, of: bots.count)
    }
}

extension WatchRelay: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        Task { @MainActor in self.publish() }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        Task { @MainActor in
            self.sent = nil
            WCSession.default.activate()
        }
    }

    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in
            self.sent = nil
            self.publish()
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        guard let command = WatchWire.decode(WatchCommand.self, from: message) else {
            replyHandler(WatchWire.encode(WatchResult.failed))
            return
        }
        Task { @MainActor in
            if case let .voice(text, language) = command {
                let background = UIApplication.shared.beginBackgroundTask(withName: "watch.voice")
                defer { UIApplication.shared.endBackgroundTask(background) }
                guard let audio = await self.voice(text, language: language) else {
                    replyHandler(WatchWire.encode(WatchResult.failed))
                    return
                }
                var reply = WatchWire.encode(WatchResult.audio)
                reply[WatchWire.audioKey] = audio
                replyHandler(reply)
                return
            }
            let result = await self.run(command)
            self.publish()
            replyHandler(WatchWire.encode(result))
        }
    }
}
