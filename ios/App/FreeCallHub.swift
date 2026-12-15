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
        UneloraGlasses.shared.connectIfKnown()
        let call = self.call
        UneloraGlasses.shared.onButtonPhoto = { [weak call] photo in call?.took(photo) }
        call.turnImage = { [unowned call] words in
            if camera.running { return await camera.snapshot() }
            guard GlassesCommand.needsImage(words) else { return nil }
            let looking = Task { await call.announce(String(localized: "Let me look.")) }
            let photo = await Self.glassesPhoto()
            await looking.value
            return photo
        }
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
        UneloraGlasses.shared.onButtonPhoto = nil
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

    /// What the glasses see when the person asks about it, so a call answers like it can see through them.
    private static func glassesPhoto() async -> PendingMessageAttachment? {
        guard let data = try? await GlassesCamera().captureFrame(timeout: 20) else { return nil }
        let photo = PendingMessageAttachment(id: UUID(), data: data, name: "Glasses.jpg", mime: "image/jpeg", kind: .image)
        do { try AttachmentPolicy.validate([photo]) } catch { return nil }
        return photo
    }

    private func showStatus() {
        guard let session, let bot = bot(in: session) else { return }
        screen.update(status: FreeCallBar.status(call: call, botName: bot.name, muted: muted), muted: muted)
    }
}
