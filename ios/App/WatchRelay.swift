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
    private var waiting: Waiting?

    /// An order sent from the watch whose reply is still to be read there.
    private struct Waiting {
        let bot: Bot
        let baseline: Set<String>
        let sentAt = Date()
        var lastSaid: String?
        var saidAt = Date()
    }

    private static let patience: TimeInterval = 10 * 60

    func attach(to session: Session) {
        guard WCSession.isSupported(), self.session == nil else { return }
        self.session = session
        cancellable = session.objectWillChange
            .throttle(for: .milliseconds(400), scheduler: RunLoop.main, latest: true)
            .sink { [weak self] _ in
                self?.publish()
                self?.readBack()
            }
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
                .init(id: $0.id, name: $0.name, color: $0.color, working: $0.busy == true)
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

    private func readBack() {
        guard let session, let order = waiting else { return }
        guard Date().timeIntervalSince(order.sentAt) < Self.patience else { return waiting = nil }
        let transcript = session.state.transcript(forThread: order.bot.threadId)
        let busy = session.state.bot(forThread: order.bot.threadId)?.currentTaskBusy == true
        if let reply = Walkie.settledReply(transcript: transcript, baseline: order.baseline, busy: busy) {
            waiting = nil
            tell(.init(agent: order.bot.name, text: Walkie.speakable(reply, limit: 400)))
        } else if busy, Date().timeIntervalSince(order.saidAt) >= Walkie.progressGap,
                  let words = Walkie.progress(transcript: transcript, baseline: order.baseline, lastSaid: order.lastSaid) {
            waiting?.lastSaid = words
            waiting?.saidAt = Date()
            tell(.init(agent: order.bot.name, text: words))
        }
    }

    private func tell(_ spoken: WatchSpoken) {
        guard !spoken.text.isEmpty, WCSession.default.isReachable else { return }
        WCSession.default.sendMessage(WatchWire.encode(spoken), replyHandler: nil)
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
            let baseline = Set(session.state.transcript(forThread: bot.threadId).map(\.id))
            waiting = nil
            let result = await deliver(text, to: [bot], in: session)
            if case .done = result { waiting = Waiting(bot: bot, baseline: baseline) }
            return result
        case let .sendAll(text):
            return await deliver(text, to: session.state.bots, in: session)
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
            let result = await self.run(command)
            self.publish()
            replyHandler(WatchWire.encode(result))
        }
    }
}
