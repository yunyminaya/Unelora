// An ElevenLabs Agents Live call on the phone: the conversation's WebSocket
// (a signed URL the computer asked for, so the key stays there), the
// microphone and the agent's audio, and the relay that tells the computer
// what was said and brings the bot's words back. The same protocol as the
// browser's `live-call-elevenlabs.ts` and `live-call-fish.ts`.
import AVFoundation
import CompanionCore
import Foundation
import OSLog

@MainActor
final class ElevenLabsLiveCallMedia: LiveCallMedia {
    /// The agent answers with 16 kHz PCM unless its first message says otherwise.
    static let defaultRate: Double = 16_000
    /// ElevenLabs expects 16 kHz 16-bit mono from the microphone.
    static let micRate: Double = 16_000
    static let delegateTool = "delegate"
    static let updatePrefix = "[OpenMausBot]"
    static let delegateAnswerWait: Duration = .seconds(8)
    static let maxPollFailures = 5

    private static let log = Logger(subsystem: "com.unelora.mobile", category: "live-call-elevenlabs")

    let events: AsyncStream<LiveCallMediaEvent>
    private let emit: AsyncStream<LiveCallMediaEvent>.Continuation
    private let session: LiveElevenLabsSession
    private let relayToken: String
    private let client: CompanionClient

    private var socket: URLSessionWebSocketTask?
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var playbackFormat: AVAudioFormat?
    private var pendingBuffers = 0
    private var closed = false
    private var ready = false
    private let micGate = MicGate()
    private var speaker: Bool?
    private var startedAt = Date()

    private var outbox: [LiveRelayEvent] = []
    private var delivered = 0
    private var flushing = false
    private var speakingSince: Int?
    private var interruptedAt = -1
    private var waiting: [String: CheckedContinuation<String?, Never>] = [:]
    private var segment = 0

    init(session: LiveElevenLabsSession, relayToken: String, client: CompanionClient) {
        let (stream, continuation) = AsyncStream<LiveCallMediaEvent>.makeStream()
        events = stream
        emit = continuation
        self.session = session
        self.relayToken = relayToken
        self.client = client
    }

    // MARK: - LiveCallMedia

    func createOffer() async throws -> String {
        throw LiveCallMediaError.offerFailed("An ElevenLabs call has no offer.")
    }

    func accept(answer: String) async throws {}

    /// Opens the conversation; resolves once ElevenLabs has started it and
    /// the microphone is open.
    func start() async throws {
        guard let url = URL(string: session.signed_url), url.scheme == "wss" else {
            throw LiveCallMediaError.offerFailed("The ElevenLabs address was not valid.")
        }
        try configureAudioSession()
        let socket = URLSession.shared.webSocketTask(with: url)
        self.socket = socket
        socket.resume()
        var override: [String: Any] = ["agent": ["prompt": ["prompt": session.instructions]]]
        if let voice = session.voice_id { override["tts"] = ["voice_id": voice] }
        try await sendJSON(["type": "conversation_initiation_client_data", "conversation_config_override": override])

        // The first message names the agent's audio format.
        var rate = Self.defaultRate
        while true {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await socket.receive()
            } catch {
                let reason = socket.closeReason.map { String(decoding: $0, as: UTF8.self) } ?? "-"
                Self.log.error("elevenlabs closed before start: code=\(socket.closeCode.rawValue, privacy: .public) reason=\(reason, privacy: .public) http=\((socket.response as? HTTPURLResponse)?.statusCode ?? 0, privacy: .public)")
                throw LiveCallMediaError.offerFailed("ElevenLabs closed the call (\(socket.closeCode.rawValue)): \(reason)")
            }
            guard let object = Self.parse(message) else { continue }
            if object["type"] as? String == "conversation_initiation_metadata" {
                let meta = object["conversation_initiation_metadata_event"] as? [String: Any]
                rate = Self.playbackRate(meta?["agent_output_audio_format"] as? String)
                break
            }
        }
        try startAudio(rate: rate)
        guard !closed else { return }
        startedAt = Date()
        ready = true
        relay(.connected)
        emit.yield(.connected)
        emit.yield(.channelOpen)
        Task { await self.receiveLoop() }
        Task { await self.pollLoop() }
    }

    func setMuted(_ muted: Bool) {
        micGate.muted = muted
    }

    func setSpeaker(_ speaker: Bool) {
        self.speaker = speaker
        applyRoute()
    }

    func sendClose() {
        relay(.ended(reason: "hung_up"))
    }

    func close() {
        guard !closed else { return }
        closed = true
        ready = false
        micGate.open = false
        for continuation in waiting.values { continuation.resume(returning: nil) }
        waiting.removeAll()
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        engine.inputNode.removeTap(onBus: 0)
        player.stop()
        engine.stop()
        let audio = AVAudioSession.sharedInstance()
        try? audio.overrideOutputAudioPort(.none)
        try? audio.setActive(false, options: .notifyOthersOnDeactivation)
        emit.finish()
    }

    // MARK: - Audio

    private func configureAudioSession() throws {
        let audio = AVAudioSession.sharedInstance()
        do {
            try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
            try audio.setActive(true)
        } catch {
            throw LiveCallMediaError.offerFailed("The audio session could not be configured: \(error.localizedDescription)")
        }
    }

    private func startAudio(rate: Double) throws {
        let input = engine.inputNode
        // Echo cancellation, so the agent does not hear itself on the loudspeaker.
        try? input.setVoiceProcessingEnabled(true)
        let inputFormat = input.outputFormat(forBus: 0)
        guard let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Self.micRate, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: inputFormat, to: micFormat),
              let playback = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false) else {
            throw LiveCallMediaError.offerFailed("The microphone format is not supported.")
        }
        playbackFormat = playback
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: playback)

        let gate = micGate
        let socket = self.socket
        input.installTap(onBus: 0, bufferSize: 2_048, format: inputFormat) { buffer, _ in
            guard gate.open, !gate.muted, let socket else { return }
            guard let data = Self.convert(buffer, with: converter, to: micFormat) else { return }
            let json = "{\"user_audio_chunk\":\"\(data.base64EncodedString())\"}"
            socket.send(.string(json)) { _ in }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            throw LiveCallMediaError.offerFailed("The microphone could not start: \(error.localizedDescription)")
        }
        player.play()
        gate.open = true
        applyRoute()
    }

    nonisolated private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to format: AVAudioFormat) -> Data? {
        let ratio = format.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var fed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, out.frameLength > 0, let samples = out.int16ChannelData else { return nil }
        return Data(bytes: samples[0], count: Int(out.frameLength) * MemoryLayout<Int16>.size)
    }

    private func play(_ pcm: Data) {
        guard let format = playbackFormat else { return }
        let frames = pcm.count / MemoryLayout<Int16>.size
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
              let channel = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = AVAudioFrameCount(frames)
        pcm.withUnsafeBytes { raw in
            let samples = raw.bindMemory(to: Int16.self)
            for i in 0..<frames { channel[i] = Float(Int16(littleEndian: samples[i])) / 32_768 }
        }
        pendingBuffers += 1
        player.scheduleBuffer(buffer) { [weak self] in
            Task { @MainActor in self?.bufferPlayed() }
        }
        if speakingSince == nil { speakingSince = elapsedMs() }
    }

    private func bufferPlayed() {
        pendingBuffers = max(0, pendingBuffers - 1)
    }

    private func applyRoute() {
        guard !closed, let speaker else { return }
        let audio = AVAudioSession.sharedInstance()
        let external = audio.currentRoute.outputs.contains { ![.builtInReceiver, .builtInSpeaker].contains($0.portType) }
        try? audio.overrideOutputAudioPort(speaker && !external ? .speaker : .none)
    }

    // MARK: - Conversation

    private func receiveLoop() async {
        while !closed, let socket {
            do {
                let message = try await socket.receive()
                guard let object = Self.parse(message) else { continue }
                handle(object)
            } catch {
                guard !closed else { return }
                Self.log.notice("elevenlabs socket closed: \(error.localizedDescription, privacy: .public)")
                relay(.ended(reason: "connection_lost"))
                emit.yield(.channelClosed)
                return
            }
        }
    }

    private func handle(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "ping":
            let event = message["ping_event"] as? [String: Any]
            Task { try? await self.sendJSON(["type": "pong", "event_id": event?["event_id"] ?? 0]) }
        case "audio":
            let event = message["audio_event"] as? [String: Any]
            let id = event?["event_id"] as? Int
            if let id, id <= interruptedAt { return }
            guard let base64 = event?["audio_base_64"] as? String, let pcm = Data(base64Encoded: base64) else { return }
            play(pcm)
        case "user_transcript":
            let event = message["user_transcription_event"] as? [String: Any]
            guard let text = (event?["user_transcript"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }
            emit.yield(.data(.inputTranscript(text + " ")))
            let now = elapsedMs()
            relay(.heard(text: String(text.prefix(2_000)), startMs: max(0, now - 1_000), endMs: now))
            segment += 1
        case "agent_response":
            let event = message["agent_response_event"] as? [String: Any]
            guard let text = (event?["agent_response"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }
            emit.yield(.data(.outputTranscript(text + " ")))
        case "agent_response_complete":
            finishSpeaking()
        case "interruption":
            let event = message["interruption_event"] as? [String: Any]
            interruptedAt = event?["event_id"] as? Int ?? interruptedAt
            player.stop()
            player.play()
            pendingBuffers = 0
            finishSpeaking()
        case "client_tool_call":
            let call = message["client_tool_call"] as? [String: Any] ?? [:]
            toolCall(name: call["tool_name"] as? String ?? "", id: call["tool_call_id"] as? String ?? "")
        default:
            break
        }
    }

    private func finishSpeaking() {
        guard let since = speakingSince else { return }
        speakingSince = nil
        relay(.spoke(startMs: since, endMs: max(since, elapsedMs())))
    }

    private func toolCall(name: String, id: String) {
        guard name == Self.delegateTool else {
            Task { try? await self.sendJSON(["type": "client_tool_result", "tool_call_id": id, "result": "There is no tool named \(name).", "is_error": true]) }
            return
        }
        let delegationId = String(id.filter { $0.isLetter || $0.isNumber || "_.:-".contains($0) }.prefix(120))
        let key = delegationId.isEmpty ? "d\(elapsedMs())" : delegationId
        Task {
            let answer = await withCheckedContinuation { (continuation: CheckedContinuation<String?, Never>) in
                waiting[key] = continuation
                relay(.delegate(id: key, atMs: elapsedMs()))
                Task {
                    try? await Task.sleep(for: Self.delegateAnswerWait)
                    if let pending = self.waiting.removeValue(forKey: key) { pending.resume(returning: nil) }
                }
            }
            let result = answer ?? "I am working on it; the result will follow as an update."
            try? await sendJSON(["type": "client_tool_result", "tool_call_id": id, "result": result, "is_error": false])
        }
    }

    // MARK: - Relay

    private func relay(_ event: LiveRelayEvent) {
        guard !closed || event == .ended(reason: "hung_up") else { return }
        outbox.append(event)
        guard !flushing else { return }
        flushing = true
        Task { await flush() }
    }

    private func flush() async {
        defer { flushing = false }
        var attempts = 0
        while !outbox.isEmpty, attempts < 10 {
            let batch = Array(outbox.prefix(20))
            do {
                let answer = try await client.liveRelay(sessionId: session.session_id, token: relayToken, events: batch, from: delivered)
                delivered += batch.count
                outbox.removeFirst(batch.count)
                apply(answer)
            } catch {
                attempts += 1
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func pollLoop() async {
        var failures = 0
        while !closed {
            do {
                let answer = try await client.liveRelay(sessionId: session.session_id, token: relayToken, wait: true)
                failures = 0
                apply(answer)
                if answer.closed { return }
            } catch {
                failures += 1
                if failures >= Self.maxPollFailures {
                    guard !closed else { return }
                    emit.yield(.failed("The computer stopped answering the call."))
                    return
                }
                try? await Task.sleep(for: .seconds(failures))
            }
        }
    }

    private func apply(_ answer: LiveRelayAnswer) {
        for command in answer.commands {
            guard !closed else { return }
            if command.type == "close" {
                emit.yield(.channelClosed)
                return
            }
            guard command.type == "append", let content = command.content else { continue }
            if let id = command.delegationId, let pending = waiting.removeValue(forKey: id) {
                pending.resume(returning: content)
                continue
            }
            let text = "\(Self.updatePrefix) \(content)"
            let type = command.kind == "thinking" ? "contextual_update" : "user_message"
            Task { try? await self.sendJSON(["type": type, "text": text]) }
        }
    }

    // MARK: - Helpers

    private func elapsedMs() -> Int { max(0, Int(Date().timeIntervalSince(startedAt) * 1_000)) }

    private func sendJSON(_ object: [String: Any]) async throws {
        guard let socket else { return }
        let data = try JSONSerialization.data(withJSONObject: object)
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }

    private static func parse(_ message: URLSessionWebSocketTask.Message) -> [String: Any]? {
        let data: Data
        switch message {
        case let .string(text): data = Data(text.utf8)
        case let .data(bytes): data = bytes
        @unknown default: return nil
        }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// The playback rate of a `pcm_<rate>` format.
    static func playbackRate(_ format: String?) -> Double {
        guard let format, format.hasPrefix("pcm_"), let rate = Double(format.dropFirst(4)), rate >= 8_000, rate <= 48_000 else {
            return defaultRate
        }
        return rate
    }
}

/// Read on the audio thread, written on the main actor; a stale read only
/// drops or sends one chunk of microphone audio.
private final class MicGate: @unchecked Sendable {
    var open = false
    var muted = false
}
