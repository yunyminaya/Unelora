// Walkie's microphone and speaker.
//
// The composer's dictation sets up the audio session and a fresh engine on
// every tap, and does it on the main thread — fine for a button you press
// once per message, choppy for a walkie-talkie. Here the session and engine
// are set up once, off the main thread, when Walkie opens, and stay running
// while it is on screen. A press only points the running tap at a new
// recognition request, so listening starts at once and the first word is
// not lost. Nothing is recognized or sent unless the button is held.
import AVFoundation
import Speech

final class WalkieMic: @unchecked Sendable {
    enum Failure: Error { case noInput }

    private let queue = DispatchQueue(label: "com.unelora.mobile.walkie.mic")
    private let lock = NSLock()
    private var lockedEngine: AVAudioEngine?
    private var engine: AVAudioEngine? {
        get { lock.withLock { lockedEngine } }
        set { lock.withLock { lockedEngine = newValue } }
    }
    private var request: SFSpeechAudioBufferRecognitionRequest?
    /// The phone's voice in a free call plays through the same engine as the
    /// microphone, so echo cancellation knows to remove it and you can talk
    /// over it.
    private let voice = AVAudioPlayerNode()
    private let voiceFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
    private var converters: [String: AVAudioConverter] = [:]
    private var observers: [NSObjectProtocol] = []
    /// Someone is using the microphone, so it is started again whenever iOS stops it.
    private var wanted = false
    private var interrupted = false
    /// Echo cancellation lets you talk over the voice in a free call, but it
    /// makes every sound the app plays quieter and phone-like, so the
    /// push-to-talk button runs without it.
    private(set) var echoCancelling = false

    /// Set up the session and start the engine. Safe to call again.
    func warm(echoCancelling: Bool) async throws {
        await MainActor.run {
            // Pause the audible voice note and pin playback off before the
            // queue below reconfigures the shared session for recording.
            VoiceNoteCenter.shared.beginInputOwnership(.walkie)
        }
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            queue.async {
                self.wanted = true
                self.interrupted = false
                if self.engine?.isRunning == true, self.echoCancelling == echoCancelling { return done.resume() }
                do {
                    try self.startEngine(echoCancelling: echoCancelling)
                    done.resume()
                } catch {
                    self.wanted = false
                    done.resume(throwing: error)
                }
            }
        }
    }

    /// Runs on `queue`.
    private func startEngine(echoCancelling: Bool) throws {
        dropEngine()
        let session = AVAudioSession.sharedInstance()
        // Play-and-record once, so speaking a reply and listening
        // again never reconfigures the session between them.
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP, .allowBluetoothHFP, .mixWithOthers])
        try session.setActive(true)
        // Unelora glasses and other Bluetooth headsets: use their
        // microphone and speaker when they are connected.
        let bluetooth = session.availableInputs?.first {
            $0.portType == .bluetoothHFP || $0.portType == .bluetoothLE
        }
        if let bluetooth, session.currentRoute.inputs.first?.uid != bluetooth.uid {
            try? session.setPreferredInput(bluetooth)
            try? session.overrideOutputAudioPort(.none)
        }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        try? input.setVoiceProcessingEnabled(echoCancelling)
        self.echoCancelling = echoCancelling
        if echoCancelling, #available(iOS 17.0, *) {
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
        }
        engine.attach(voice)
        engine.connect(voice, to: engine.mainMixerNode, format: voiceFormat)
        self.engine = engine
        do {
            try tapAndStart(engine)
        } catch {
            dropEngine()
            throw error
        }
        watchSession()
    }

    /// Runs on `queue`. After a route change a tap keeps its old sample rate and captures silence (iOS 17-26),
    /// so it is always installed again.
    private func tapAndStart(_ engine: AVAudioEngine) throws {
        let input = engine.inputNode
        input.removeTap(onBus: 0)
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { throw Failure.noInput }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            self?.feed(buffer)
        }
        engine.prepare()
        try engine.start()
    }

    /// Runs on `queue`. Stopping the voice node also releases whoever waits in `afterQueued`.
    private func dropEngine() {
        guard let engine else { return }
        voice.stop()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        engine.detach(voice)
        self.engine = nil
    }

    /// Runs on `queue`. A phone call, Siri, or a Bluetooth change stops the engine and nothing in iOS starts it again.
    private func watchSession() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] note in
                let changed = (note.object as? AVAudioEngine).map(ObjectIdentifier.init)
                self?.queue.async {
                    guard let self, let engine = self.engine, changed == ObjectIdentifier(engine), !engine.isRunning else { return }
                    self.voice.stop()
                    if self.interrupted || (try? self.tapAndStart(engine)) != nil { return }
                    self.recover(attempt: 0)
                }
            },
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
                let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                let began = raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .began
                self?.queue.async {
                    guard let self else { return }
                    self.interrupted = began
                    if began { self.voice.stop() } else { self.recover(attempt: 0) }
                }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async {
                    self?.interrupted = false
                    self?.recover(attempt: 0)
                }
            },
        ]
    }

    /// Runs on `queue`.
    private func recover(attempt: Int) {
        guard wanted, !interrupted else { return }
        if attempt > 0, engine?.isRunning == true { return }
        if (try? startEngine(echoCancelling: echoCancelling)) != nil { return }
        guard attempt < 8 else { return }
        queue.asyncAfter(deadline: .now() + 1) { self.recover(attempt: attempt + 1) }
    }

    var isRunning: Bool { engine?.isRunning == true }

    /// Stop the engine and give the audio session back.
    func cool() {
        route(nil)
        queue.async {
            self.wanted = false
            self.interrupted = false
            self.observers.forEach(NotificationCenter.default.removeObserver)
            self.observers = []
            self.dropEngine()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            Task { @MainActor in
                // Return the session only after it is deactivated, so a
                // voice note starting in between cannot have its session
                // torn down by the line above.
                VoiceNoteCenter.shared.endInputOwnership(.walkie)
            }
        }
    }

    /// Where captured audio goes; nil drops it.
    func route(_ request: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock()
        self.request = request
        lock.unlock()
    }

    /// Queue speech audio (from `AVSpeechSynthesizer.write`) to play.
    func play(_ buffer: AVAudioPCMBuffer) {
        queue.async {
            guard self.engine?.isRunning == true, buffer.frameLength > 0, let ready = self.converted(buffer) else { return }
            self.voice.scheduleBuffer(ready)
            if !self.voice.isPlaying { self.voice.play() }
        }
    }

    /// Calls `done` once everything queued before it has been heard.
    func afterQueued(_ callback: @escaping @Sendable () -> Void) {
        // AVAudioPlayerNode can call a buffer's completion more than once (iOS 18–26, on stop or an engine reset), and a continuation resumed twice traps.
        let once = OnceFlag()
        let done: @Sendable () -> Void = { if once.claim() { callback() } }
        queue.async {
            guard self.engine?.isRunning == true, let silence = AVAudioPCMBuffer(pcmFormat: self.voiceFormat, frameCapacity: 1) else { return done() }
            silence.frameLength = 1
            self.voice.scheduleBuffer(silence, completionCallbackType: .dataPlayedBack) { _ in done() }
            if !self.voice.isPlaying { self.voice.play() }
        }
    }

    /// Silence the voice at once, dropping what is queued.
    func stopVoice() {
        queue.async { self.voice.stop() }
    }

    private func converted(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format == voiceFormat { return buffer }
        let key = buffer.format.description
        let converter = converters[key] ?? AVAudioConverter(from: buffer.format, to: voiceFormat)
        guard let converter else { return nil }
        converters[key] = converter
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * voiceFormat.sampleRate / buffer.format.sampleRate) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: voiceFormat, frameCapacity: capacity) else { return nil }
        var fed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed { status.pointee = .noDataNow; return nil }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        return error == nil && out.frameLength > 0 ? out : nil
    }

    private func feed(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        let request = self.request
        lock.unlock()
        request?.append(buffer)
    }
}

/// Plays one clip of speech audio and returns when it has finished.
@MainActor
final class WalkiePlayer: NSObject, AVAudioPlayerDelegate {
    private var player: AVAudioPlayer?
    private var waiter: CheckedContinuation<Void, Never>?

    func play(_ audio: Data) async throws {
        let player = try AVAudioPlayer(data: audio)
        player.delegate = self
        player.prepareToPlay()
        self.player = player
        await withCheckedContinuation { continuation in
            waiter = continuation
            if !player.play() { finish() }
        }
    }

    func stop() {
        player?.stop()
        player = nil
        finish()
    }

    private func finish() {
        waiter?.resume()
        waiter = nil
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let id = ObjectIdentifier(player)
        Task { @MainActor in self.finished(id) }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        let id = ObjectIdentifier(player)
        Task { @MainActor in self.finished(id) }
    }

    private func finished(_ id: ObjectIdentifier) {
        guard let player, ObjectIdentifier(player) == id else { return }
        self.player = nil
        finish()
    }
}

/// True the first time only, from any thread.
final class OnceFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var used = false
    func claim() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if used { return false }
        used = true
        return true
    }
}
