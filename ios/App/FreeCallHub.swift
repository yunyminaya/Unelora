import Combine
import SwiftUI
import CompanionCore

/// The free call belongs to the app, not to a chat screen: it keeps talking while the person moves to other screens,
/// other apps or locks the phone, and ends only when they hang up.
@MainActor
final class FreeCallHub: ObservableObject {
    static let shared = FreeCallHub()

    @Published private(set) var botId: String?
    @Published private(set) var muted = false
    let call = WalkieController()
    let camera = FreeCallCamera()
    private let screen = FreeCallNowPlaying()
    private weak var session: Session?
    private var watching: Set<AnyCancellable> = []

    var isActive: Bool { botId != nil }

    func bot(in session: Session) -> Bot? {
        botId.flatMap { id in session.state.bots.first { $0.id == id } }
    }

    func start(_ bot: Bot, session: Session) {
        if botId != nil { end() }
        self.session = session
        muted = false
        botId = bot.id
        session.holdsForFreeCall = true
        screen.start(botName: bot.name, color: bot.color) { [weak self] mute in self?.setMuted(mute) }
        let camera = self.camera
        call.turnImage = { camera.running ? await camera.snapshot() : nil }
        session.$state
            .sink { [weak self] state in if self?.botId != nil { self?.call.observe(state) } }
            .store(in: &watching)
        call.$phase
            .sink { [weak self] _ in DispatchQueue.main.async { self?.showStatus() } }
            .store(in: &watching)
        Task {
            await call.prepare()
            resume()
        }
    }

    func setMuted(_ value: Bool) {
        guard botId != nil, value != muted else { return }
        muted = value
        if value { call.endHandsFree() } else { resume() }
        showStatus()
    }

    func end() {
        guard botId != nil else { return }
        botId = nil
        watching.removeAll()
        call.shutdown()
        screen.stop()
        camera.stop()
        session?.holdsForFreeCall = false
        if UIApplication.shared.applicationState == .background { session?.linger() }
    }

    private func resume() {
        guard let id = botId, !muted, let session else { return }
        call.speaksReplies = true
        call.startHandsFree(session: session) { [weak session] in
            session?.state.bots.first { $0.id == id }
        }
    }

    private func showStatus() {
        guard let session, let bot = bot(in: session) else { return }
        screen.update(status: FreeCallBar.status(call: call, botName: bot.name, muted: muted), muted: muted)
    }
}

/// The call's strip at the top of every screen while it goes on: who you are talking to, mute and hang up.
struct FreeCallStrip: View {
    @ObservedObject var hub: FreeCallHub
    @ObservedObject var call: WalkieController
    let session: Session

    var body: some View {
        if let bot = hub.bot(in: session) {
            HStack(spacing: 10) {
                Image(systemName: "phone.fill").foregroundStyle(.green)
                Text(FreeCallBar.status(call: call, botName: bot.name, muted: hub.muted))
                    .font(.footnote.weight(.semibold))
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button { hub.setMuted(!hub.muted) } label: {
                    Image(systemName: hub.muted ? "mic.slash.fill" : "mic.fill")
                }
                .accessibilityLabel(hub.muted ? "Unmute" : "Mute")
                Button { hub.end() } label: {
                    Image(systemName: "phone.down.fill").foregroundStyle(.red)
                }
                .accessibilityLabel("Hang up")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(.regularMaterial, in: Capsule())
            .padding(.horizontal, 12)
        }
    }
}
