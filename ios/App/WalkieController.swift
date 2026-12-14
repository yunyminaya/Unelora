// Walkie mode's engine: hold to talk, check the words, send, hear the answer.
//
// Listening runs on `WalkieMic`, which is kept warm while Walkie is open so a
// press starts at once. Letting go waits briefly for the recognizer's final
// transcript and puts it up for review — editable, with Send and Discard —
// because a misheard word sent to an agent is work done wrong. Sending is
// `Session.send`, so the message lands in the bot's current thread like any
// other. Listening is Apple's recognizer on the phone; the answer is spoken
// by ElevenLabs, called straight from the phone with a key kept in its
// Keychain. Without a key, or when ElevenLabs fails, the phone's best
// installed voice reads it instead.
import AVFoundation
import CompanionCore
import UIKit
import Speech
import SwiftUI

/// One row of the Walkie roster: a bot and the most urgent thing about it.
struct WalkieAgent: Identifiable, Hashable {
    enum Status: Int, Comparable {
        case needsYou = 0, working, done, idle
        static func < (a: Status, b: Status) -> Bool { a.rawValue < b.rawValue }

        var label: LocalizedStringKey {
            switch self {
            case .needsYou: "Needs you"
            case .working: "Working"
            case .done: "Done"
            case .idle: "Idle"
            }
        }
    }

    let bot: Bot
    let status: Status
    let line: String
    var id: String { bot.id }
}

extension CompanionState {
    /// Every visible bot, most urgent first. The status is the Updates
    /// logic folded to one row per bot, so Walkie and the Updates pill never
    /// disagree about who needs you.
    var walkieRoster: [WalkieAgent] {
        var byBot: [String: ChatUpdate] = [:]
        for update in updates(detail: .stored) {
            if case let .bot(bot) = update.chat, byBot[bot.id] == nil { byBot[bot.id] = update }
        }
        let rows = bots.filter { $0.hidden != true }.map { bot -> WalkieAgent in
            guard let update = byBot[bot.id] else {
                let about = bot.description.split(whereSeparator: \.isNewline).first.map(String.init)
                return WalkieAgent(bot: bot, status: .idle, line: about ?? String(localized: "Ready"))
            }
            let status: WalkieAgent.Status = switch update.kind {
            case .needsYou: .needsYou
            case .working: .working
            case .toReview: .done
            }
            let line = update.line.isEmpty ? String(localized: "Finished — tap Replay or open the chat") : update.line
            return WalkieAgent(bot: bot, status: status, line: line)
        }
        return rows.enumerated()
            .sorted { ($0.element.status, $0.offset) < ($1.element.status, $1.offset) }
            .map(\.element)
    }
}

@MainActor
final class WalkieController: ObservableObject {
    enum Phase: Equatable { case idle, listening, transcribing, review, sending, waiting, speaking }

    @Published private(set) var phase: Phase = .idle
    /// The live transcript while you hold the button.
    @Published private(set) var heard = ""
    /// What Send will send: the transcript, editable while reviewing.
    @Published var draft = ""
    /// The last answer, and who gave it.
    @Published private(set) var reply = ""
    @Published private(set) var replyFrom = ""
    /// One short line when something needs your attention.
    @Published private(set) var note: String?

    var speaksReplies = true {
        didSet { if !speaksReplies { stopVoice() } }
    }

    private let mic = WalkieMic()
    private let player = WalkiePlayer()
    private let synthesizer = AVSpeechSynthesizer()
    private let voiceDelegate = VoiceDelegate()

    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    private var finalArrived = false
    private var finalWaiter: CheckedContinuation<Void, Never>?
    private var ready = false
    private var preparing = false
    private var startWhenReady = false

    private var pending: Pending?
    private var replyVoice: String?
    private var speaking: Task<Void, Never>?
    private var deviceWaiter: CheckedContinuation<Void, Never>?

    @Published private(set) var continuous = false
    @Published private(set) var glassesPreview: UIImage?
    private var glasses: GlassesCamera?
    private var continuousTask: Task<Void, Never>?
    private var continuousSession: Session?
    private var continuousTarget: Bot?
    private var translatingConversation = false
    private var silenceTask: Task<Void, Never>?
    private var turnWaiter: CheckedContinuation<Void, Never>?
    private var speechWaiter: CheckedContinuation<Void, Never>?
    private let glassesDisplay = GlassesDisplay()

    private struct Pending {
        let threadId: String
        let name: String
        let voiceId: String?
        let baseline: Set<String>
        let sentAt: Date
    }

    /// Stop waiting for an answer after this long; the chat still gets it.
    private static let patience: TimeInterval = 10 * 60
    /// How long a release waits for the recognizer's final words.
    private static let finalGrace: Duration = .milliseconds(1200)

    init() {
        synthesizer.delegate = voiceDelegate
        voiceDelegate.onFinish = { [weak self] in
            self?.deviceWaiter?.resume()
            self?.deviceWaiter = nil
        }
    }

    // MARK: - Microphone

    /// Ask for access and start the microphone, so a press listens at once.
    func prepare() async {
        guard !ready, !preparing else { return }
        preparing = true
        defer { preparing = false }

        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard speech == .authorized, await MicrophonePermission.request() else {
            return fail(String(localized: "Walkie needs Microphone and Speech Recognition access. Turn them on in Settings."))
        }
        recognizer = Dictation.localeCandidates()
            .compactMap { SFSpeechRecognizer(locale: $0) }
            .first { $0.isAvailable }
        guard recognizer != nil else {
            return fail(String(localized: "Speech recognition isn't available for this language."))
        }
        do {
            try await mic.warm()
        } catch {
            return fail(String(localized: "Couldn't start the microphone."))
        }
        ready = true
        if startWhenReady, phase == .listening {
            startWhenReady = false
            startRecognition()
        }
    }

    /// Give the microphone back: leaving Walkie, or the app leaving the screen.
    func suspend() {
        if continuous { stopContinuous() }
        cancelRecognition()
        mic.cool()
        ready = false
        startWhenReady = false
        if phase == .listening || phase == .transcribing { phase = .idle }
    }

    private func fail(_ message: String) {
        note = message
        startWhenReady = false
        if phase == .listening { phase = .idle }
    }

    // MARK: - Talking

    func pressBegan() {
        guard [.idle, .waiting, .speaking].contains(phase) else { return }
        stopVoice()
        note = nil
        heard = ""
        phase = .listening
        Haptics.impact(.medium)
        if ready {
            startRecognition()
        } else {
            startWhenReady = true
            Task { await prepare() }
        }
    }

    private func scheduleSilenceCheck(_ last: String) {
        silenceTask?.cancel()
        silenceTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(1600))
            guard let self, !Task.isCancelled, self.continuous, self.phase == .listening, self.heard == last else { return }
            self.finishContinuousTurn()
        }
    }

    private func finishContinuousTurn() {
        guard continuous, phase == .listening else { return }
        startWhenReady = false
        guard let request else {
            phase = .idle
            return
        }
        phase = .transcribing
        mic.route(nil)
        request.endAudio()
        Task { @MainActor [weak self] in
            guard let self else { return }
            await self.waitForFinal()
            self.cancelRecognition()
            let words = self.heard.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !words.isEmpty else {
                if self.continuous { self.phase = .listening; self.startRecognition() }
                return
            }
            self.draft = words
            self.turnWaiter?.resume()
            self.turnWaiter = nil
        }
    }

    func startContinuous(session: Session, target: Bot) async {
        guard !continuous else { return }
        note = nil
        await prepare()
        guard ready else { return }
        continuous = true
        continuousSession = session
        continuousTarget = target
        glasses = GlassesCamera()
        glasses?.onPreview = { [weak self] image in self?.glassesPreview = image }
        Task { [weak self] in
            do { try await self?.glasses?.beginStreaming() } catch {
                self?.note = "Cámara de las gafas: \(error.localizedDescription) Sigo con la voz."
            }
        }
        continuousTask?.cancel()
        continuousTask = Task { [weak self] in await self?.runContinuous() }
    }

    func stopContinuous() {
        continuous = false
        translatingConversation = false
        continuousTask?.cancel()
        continuousTask = nil
        silenceTask?.cancel()
        silenceTask = nil
        turnWaiter?.resume()
        turnWaiter = nil
        speechWaiter?.resume()
        speechWaiter = nil
        stopVoice()
        glasses?.endStreaming()
        glasses = nil
        glassesPreview = nil
        Task { [weak self] in await self?.glassesDisplay.stop() }
        cancelRecognition()
        if phase != .idle { phase = .idle }
    }

    private func runContinuous() async {
        while continuous, !Task.isCancelled, let session = continuousSession, let target = continuousTarget {
            heard = ""
            draft = ""
            phase = .listening
            startRecognition()
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                turnWaiter = continuation
            }
            guard continuous, !Task.isCancelled else { break }
            let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !words.isEmpty else { continue }
            await sendContinuous(words: words, session: session, target: target)
        }
        if continuous { continuous = false }
        if phase != .idle, phase != .waiting, phase != .sending, phase != .speaking { phase = .idle }
    }

    /// Whether what was said is asking Unelora to look through the glasses.
    private func asksAboutWhatIsSeen(_ words: String) -> Bool {
        let text = words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        let cues = [
            "estoy viendo", "estas viendo", "esto que veo", "que estoy viendo",
            "que veo", "que es esto", "mira esto", "mirame", "mira ", "mira,",
            "lee esto", "lee ", "traduce ", "que dice", "esta foto", "con las gafas",
            "toma una foto", "saca una foto", "foto",
            "quienes son", "quien son", "dime quienes", "dime quien",
            "placa", "vehiculo", "carro", "coche", "matricula"
        ]
        return cues.contains { text.contains($0) }
    }

    private func asksToStartRecording(_ words: String) -> Bool {
        let text = words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        guard !text.contains("no grabes") && !text.contains("no grabar") else { return false }
        let cues = ["graba", "grabar", "empieza a grabar", "empieza a grabar video", "graba video"]
        return cues.contains { text.contains($0) }
    }

    private func asksToStopRecording(_ words: String) -> Bool {
        let text = words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        let cues = ["para de grabar", "deja de grabar", "deten la grabacion", "deten grabacion", "stop grabacion"]
        return cues.contains { text.contains($0) }
    }

    private func asksToStartTranslation(_ words: String) -> Bool {
        let text = words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        let cues = [
            "traduce lo que dice", "traduce lo que habla", "traduce lo que hablan",
            "traduce lo que me hablan", "traduce lo que estan diciendo",
            "traduce la conversacion", "modo traductor", "traduceme lo que",
            "traduce lo que esta persona dice", "traduce lo que dicen"
        ]
        return cues.contains { text.contains($0) }
    }

    private func asksToStopTranslation(_ words: String) -> Bool {
        let text = words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        let cues = ["para de traducir", "deja de traducir", "no traduzcas mas", "stop traduccion", "termina la traduccion"]
        return cues.contains { text.contains($0) }
    }

    private func addSavedPeople(to attachments: inout [PendingMessageAttachment], outgoingWords: inout String) {
        var peopleAdded = 0
        for person in PeopleStore.shared.people().prefix(AttachmentPolicy.maximumItems - 1) {
            guard attachments.count < AttachmentPolicy.maximumItems,
                  let image = PeopleStore.shared.image(for: person),
                  let jpeg = image.jpegData(compressionQuality: 0.75) else { continue }
            let photo = PendingMessageAttachment(
                id: UUID(), data: jpeg, name: "Persona-\(person.name).jpg", mime: "image/jpeg", kind: .image
            )
            if (try? AttachmentPolicy.validate(attachments + [photo])) != nil {
                attachments.append(photo)
                peopleAdded += 1
            }
        }
        if peopleAdded > 0 {
            outgoingWords += "\n\n(La primera foto es lo que veo con las gafas. Si en ella aparecen personas que coinciden con las fotos guardadas con su nombre, dime TODOS sus nombres. Si alguien no coincide con ninguna foto guardada, no digas su nombre ni lo identifiques.)"
        }
    }

    private func sendContinuous(words: String, session: Session, target: Bot) async {
        let baseline = Set(session.state.transcript(forThread: target.threadId).map(\.id))
        var attachments: [PendingMessageAttachment] = []
        var outgoingWords = words
        var recordingAction = false
        if asksToStopTranslation(words) {
            translatingConversation = false
            outgoingWords = "Dejé de traducir la conversación."
        } else if asksToStartTranslation(words) {
            translatingConversation = true
            outgoingWords = "Listo, estoy escuchando y traduciendo lo que hablan. Para parar, dime «para de traducir»."
        } else if translatingConversation {
            outgoingWords = "Traduce al español lo que dice la persona. No respondas al contenido, solo traduce: \(words)"
        }
        if asksToStopRecording(words) {
            if let glasses {
                do {
                    try await glasses.stopRecording()
                    outgoingWords = "Ya paré la grabación de video con las gafas. " + words
                    recordingAction = true
                } catch {}
            }
        } else if asksToStartRecording(words) {
            if let glasses {
                do {
                    try await glasses.startRecording()
                    outgoingWords = "Estoy grabando video con las gafas. " + words
                    recordingAction = true
                } catch {}
            }
        }
        if !recordingAction, asksAboutWhatIsSeen(words) {
            if let glasses {
                // The glasses only take a photo when asked; the frame is new for
                // each "estoy viendo" request and stays connected in between.
                if let data = try? await glasses.captureFrame() {
                    let photo = PendingMessageAttachment(id: UUID(), data: data, name: "Glasses.jpg", mime: "image/jpeg", kind: .image)
                    if (try? AttachmentPolicy.validate([photo])) != nil { attachments.append(photo) }
                }
            }
            addSavedPeople(to: &attachments, outgoingWords: &outgoingWords)
        }
        note = nil
        phase = .sending
        let sent = await session.send(text: outgoingWords, attachments: attachments, to: .bot(target))
        guard continuous, !Task.isCancelled else { return }
        guard sent else {
            note = session.actionError ?? "No se pudo enviar."
            session.actionError = nil
            return
        }
        reply = ""
        pending = Pending(threadId: target.threadId, name: target.name, voiceId: nil, baseline: baseline, sentAt: Date())
        phase = .waiting
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            speechWaiter = continuation
        }
    }

    private func startRecognition() {
        guard let recognizer else { return }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        let id = ObjectIdentifier(request)
        self.request = request
        finalArrived = false
        mic.route(request)
        recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let done = result?.isFinal == true || error != nil
            Task { @MainActor in self?.recognized(text, done: done, for: id) }
        }
    }

    private func recognized(_ text: String?, done: Bool, for id: ObjectIdentifier) {
        guard let request, ObjectIdentifier(request) == id else { return }
        if let text, !text.isEmpty, phase == .listening || phase == .transcribing { heard = text }
        if done { resumeFinal() }
        if continuous, phase == .listening, let text, !text.isEmpty { scheduleSilenceCheck(text) }
    }

    func pressEnded() async {
        guard phase == .listening else { return }
        startWhenReady = false
        Haptics.impact(.light)
        guard let request else {
            phase = .idle
            note = String(localized: "Didn't catch that. Keep holding the button while you talk.")
            return
        }
        phase = .transcribing
        mic.route(nil)
        request.endAudio()
        await waitForFinal()
        cancelRecognition()
        let words = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else {
            phase = .idle
            note = String(localized: "Didn't catch that. Keep holding the button while you talk.")
            return
        }
        draft = words
        phase = .review
    }

    private func waitForFinal() async {
        guard !finalArrived else { return }
        await withCheckedContinuation { continuation in
            finalWaiter = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: Self.finalGrace)
                self?.resumeFinal()
            }
        }
    }

    private func resumeFinal() {
        finalArrived = true
        finalWaiter?.resume()
        finalWaiter = nil
    }

    private func cancelRecognition() {
        mic.route(nil)
        recognition?.cancel()
        recognition = nil
        request = nil
        resumeFinal()
    }

    func discard() {
        draft = ""
        heard = ""
        note = nil
        phase = .idle
    }

    func send(session: Session, target: Bot?) async {
        guard phase == .review else { return }
        let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return discard() }
        guard let target else {
            note = String(localized: "Pick an agent to talk to first.")
            return
        }
        heard = words
        note = nil
        phase = .sending
        Haptics.impact(.light)
        let baseline = Set(session.state.transcript(forThread: target.threadId).map(\.id))
        // Walkie speaks through ElevenLabs on the phone. Only carry the
        // agent's saved voice across when the computer is using the same
        // provider; Fish, system, and Chatterbox IDs are not compatible.
        let voiceId = await session.configStatus()?.walkieAgentVoice(target.voice)
        session.actionError = nil
        var attachments: [PendingMessageAttachment] = []
        var outgoingWords = words
        var recordingAction = false
        if asksToStopTranslation(words) {
            translatingConversation = false
            outgoingWords = "Dejé de traducir la conversación."
        } else if asksToStartTranslation(words) {
            translatingConversation = true
            outgoingWords = "Listo, estoy escuchando y traduciendo lo que hablan. Para parar, dime «para de traducir»."
        } else if translatingConversation {
            outgoingWords = "Traduce al español lo que dice la persona. No respondas al contenido, solo traduce: \(words)"
        }
        if asksToStopRecording(words) {
            let camera = GlassesCamera()
            do {
                try await camera.stopRecording()
                outgoingWords = "Ya paré la grabación de video con las gafas. " + words
                recordingAction = true
            } catch {}
        } else if asksToStartRecording(words) {
            let camera = GlassesCamera()
            do {
                try await camera.startRecording()
                outgoingWords = "Estoy grabando video con las gafas. " + words
                recordingAction = true
            } catch {}
        }
        if !recordingAction, asksAboutWhatIsSeen(words) {
            let camera = GlassesCamera()
            if let data = try? await camera.captureFrame() {
                let photo = PendingMessageAttachment(id: UUID(), data: data, name: "Glasses.jpg", mime: "image/jpeg", kind: .image)
                if (try? AttachmentPolicy.validate([photo])) != nil { attachments.append(photo) }
            }
            addSavedPeople(to: &attachments, outgoingWords: &outgoingWords)
        }
        await session.send(text: outgoingWords, attachments: attachments, to: .bot(target))
        if let error = session.actionError {
            // Said here, where you are looking, rather than as an alert
            // behind this full-screen view. The draft stays for a retry.
            session.actionError = nil
            phase = .review
            note = error
            return
        }
        draft = ""
        pending = Pending(
            threadId: target.threadId, name: target.name,
            voiceId: voiceId,
            baseline: baseline, sentAt: Date()
        )
        reply = ""
        phase = .waiting
        observe(session.state)
    }

    /// Called on every state change; speaks the answer once the turn settles.
    func observe(_ state: CompanionState) {
        guard phase == .waiting, let pending else { return }
        let busy = state.bot(forThread: pending.threadId)?.currentTaskBusy == true
        if let answer = Walkie.settledReply(
            transcript: state.transcript(forThread: pending.threadId),
            baseline: pending.baseline,
            busy: busy
        ) {
            self.pending = nil
            reply = answer
            replyFrom = pending.name
            replyVoice = pending.voiceId
            Haptics.success()
            let shown = Walkie.speakable(answer)
            Task { [weak self] in await self?.glassesDisplay.show(shown) }
            if speaksReplies { speak(answer) } else if continuous {
                phase = .idle
                speechWaiter?.resume()
                speechWaiter = nil
            } else { phase = .idle }
        } else if Date().timeIntervalSince(pending.sentAt) > Self.patience {
            self.pending = nil
            phase = .idle
            note = String(localized: "\(pending.name) is still working. The answer will be in the chat.")
            speechWaiter?.resume()
            speechWaiter = nil
        }
    }

    func replay() {
        guard !reply.isEmpty else { return }
        speak(reply)
    }

    /// Stop talking if the phone is talking; otherwise stop the bot's turn.
    func stop(session: Session, target: Bot?) async {
        if phase == .speaking { return stopVoice() }
        guard let target, target.currentTaskBusy == true else { return }
        await session.interrupt(bot: target)
        pending = nil
        phase = .idle
        note = String(localized: "Stopped \(target.name).")
    }

    func shutdown() {
        stopContinuous()
        suspend()
        stopVoice()
        pending = nil
        phase = .idle
    }

    // MARK: - Voice

    /// A short line in the current voice settings, for the voice sheet.
    func sample(agentVoice: String?) {
        replyVoice = agentVoice
        speak(String(localized: "Hi. This is how your agents will sound in Walkie."))
    }

    private func speak(_ text: String) {
        stopVoice()
        let parts = Walkie.utterances(Walkie.speakable(text))
        guard !parts.isEmpty else { return }
        phase = .speaking
        let agentVoice = replyVoice
        speaking = Task { [weak self] in
            await self?.play(parts, agentVoice: agentVoice)
            guard let self, !Task.isCancelled else { return }
            self.speaking = nil
            if self.phase == .speaking { self.phase = .idle }
            self.speechWaiter?.resume()
            self.speechWaiter = nil
        }
    }

    /// ElevenLabs from this phone, one utterance at a time, fetching the next
    /// while the current one plays. The first utterance settles the voice: an
    /// agent's voice from another ElevenLabs account falls through to the one
    /// chosen here. Without a key, or on any failure, the phone's own voice
    /// reads the rest.
    private func play(_ parts: [String], agentVoice: String?) async {
        guard let key = WalkieVoiceKey.read() else {
            note = String(localized: "Add your ElevenLabs key with the voice button at the top. Using the phone's voice for now.")
            return await deviceSpeak(parts.joined(separator: " "))
        }
        let defaults = UserDefaults.standard
        let useAgentVoices = defaults.object(forKey: WalkieVoicePrefs.useAgentVoices) as? Bool ?? true
        let chosen = defaults.string(forKey: WalkieVoicePrefs.voiceId)
        var candidates: [String] = []
        for voice in [useAgentVoices ? agentVoice : nil, chosen, ElevenLabs.defaultVoiceId] {
            if let voice, !voice.isEmpty, !candidates.contains(voice) { candidates.append(voice) }
        }

        var voice = ElevenLabs.defaultVoiceId
        var audio: Data?
        var failure: Error?
        for candidate in candidates {
            do {
                audio = try await ElevenLabs.speech(text: parts[0], voiceId: candidate, key: key)
                voice = candidate
                break
            } catch {
                guard !Task.isCancelled else { return }
                failure = error
                // A key, credit or rate problem is the same for every voice.
                if let status = (error as? ElevenLabs.Failure)?.status, [401, 402, 403, 429].contains(status) { break }
            }
        }
        guard var current = audio else {
            return await fallBack(parts, failure: failure)
        }

        for index in parts.indices {
            var next: Task<Data, Error>?
            if index + 1 < parts.count {
                let upcoming = parts[index + 1]
                let settled = voice
                next = Task { try await ElevenLabs.speech(text: upcoming, voiceId: settled, key: key) }
            }
            do {
                try await player.play(current)
            } catch {
                next?.cancel()
                guard !Task.isCancelled else { return }
                return await fallBack(Array(parts[index...]), failure: error)
            }
            guard !Task.isCancelled else { next?.cancel(); return }
            guard let next else { return }
            do {
                current = try await next.value
            } catch {
                guard !Task.isCancelled else { return }
                return await fallBack(Array(parts[(index + 1)...]), failure: error)
            }
        }
    }

    private func fallBack(_ parts: [String], failure: Error?) async {
        let reason = failure?.localizedDescription ?? String(localized: "ElevenLabs didn't answer.")
        note = String(localized: "\(reason) The phone read it instead.")
        await deviceSpeak(parts.joined(separator: " "))
    }

    private func deviceSpeak(_ text: String) async {
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = Self.bestDeviceVoice()
        await withCheckedContinuation { continuation in
            deviceWaiter = continuation
            synthesizer.speak(utterance)
        }
    }

    /// The highest-quality installed voice for the phone's language —
    /// premium or enhanced when someone has downloaded one.
    private static func bestDeviceVoice() -> AVSpeechSynthesisVoice? {
        let language = AVSpeechSynthesisVoice.currentLanguageCode()
        let voices = AVSpeechSynthesisVoice.speechVoices()
        let exact = voices.filter { $0.language == language }
        let pool = exact.isEmpty ? voices.filter { $0.language.hasPrefix(String(language.prefix(2))) } : exact
        return pool.max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: language)
    }

    private func stopVoice() {
        speaking?.cancel()
        speaking = nil
        player.stop()
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        deviceWaiter?.resume()
        deviceWaiter = nil
        if phase == .speaking { phase = .idle }
    }
}

private final class VoiceDelegate: NSObject, AVSpeechSynthesizerDelegate {
    var onFinish: (@MainActor () -> Void)?

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { finish() }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { finish() }

    private func finish() {
        let done = onFinish
        Task { @MainActor in done?() }
    }
}
