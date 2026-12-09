import Accelerate
import AVFoundation
import NaturalLanguage

/// The computer's natural voice speaks Spanish and English; the reply's own
/// language picks it, so an agent answering in English sounds English.
enum NaturalVoiceLanguage {
    static func of(_ text: String) -> String {
        let recognizer = NLLanguageRecognizer()
        recognizer.languageConstraints = [.spanish, .english]
        recognizer.processString(text)
        let home = Locale.preferredLanguages.first?.hasPrefix("es") == true ? "es" : "en"
        let other = home == "es" ? NLLanguage.english : NLLanguage.spanish
        // Short or mixed text stays in the phone's language: the other voice reading it is not understood.
        let confidence = recognizer.languageHypotheses(withMaximum: 2)[other] ?? 0
        return text.count >= 12 && confidence > 0.85 ? (home == "es" ? "en" : "es") : home
    }

    /// Compressed speech (MP3 from ElevenLabs) as one buffer.
    static func decodedMP3(_ data: Data) -> AVAudioPCMBuffer? {
        let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).mp3")
        defer { try? FileManager.default.removeItem(at: url) }
        guard (try? data.write(to: url)) != nil, let file = try? AVAudioFile(forReading: url),
              let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: buffer)) != nil, buffer.frameLength > 0 else { return nil }
        return buffer
    }

    /// A WAV from the computer as one buffer. Pocket TTS streams its WAV with
    /// unknown sizes in the header, so the samples are read from the data
    /// chunk to the end rather than through AVAudioFile.
    static func pcm(_ wav: Data) -> AVAudioPCMBuffer? {
        let bytes = [UInt8](wav)
        guard bytes.count > 44, bytes[0...3] == [0x52, 0x49, 0x46, 0x46] else { return nil }
        func u16(_ i: Int) -> Int { Int(bytes[i]) | Int(bytes[i + 1]) << 8 }
        func u32(_ i: Int) -> Int { u16(i) | u16(i + 2) << 16 }
        var format = (code: 0, channels: 0, rate: 0, bits: 0)
        var offset = 12
        var dataStart: Int?
        while offset + 8 <= bytes.count {
            let id = String(bytes: bytes[offset..<offset + 4], encoding: .ascii)
            let size = u32(offset + 4)
            if id == "fmt " {
                guard size >= 16, bytes.count - offset >= 24 else { return nil }
                format = (u16(offset + 8), u16(offset + 10), u32(offset + 12), u16(offset + 22))
            } else if id == "data" {
                dataStart = offset + 8
                break
            }
            offset += 8 + size + (size & 1)
        }
        guard let start = dataStart, format.channels > 0, format.rate > 0 else { return nil }
        let sampleBytes = format.bits / 8
        guard sampleBytes > 0 else { return nil }
        let frames = (bytes.count - start) / (sampleBytes * format.channels)
        guard frames > 0,
              let out = AVAudioFormat(standardFormatWithSampleRate: Double(format.rate), channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: AVAudioFrameCount(frames)),
              let samples = buffer.floatChannelData?[0]
        else { return nil }
        let stride = sampleBytes * format.channels
        for frame in 0..<frames {
            let at = start + frame * stride
            switch (format.code, format.bits) {
            case (3, 32):
                samples[frame] = Float(bitPattern: UInt32(u32(at)))
            case (1, 16):
                samples[frame] = Float(Int16(bitPattern: UInt16(u16(at)))) / 32_768
            default:
                return nil
            }
        }
        var peak: Float = 0
        var rms: Float = 0
        let count = vDSP_Length(frames)
        vDSP_maxmgv(samples, 1, &peak, count)
        vDSP_rmsqv(samples, 1, &rms, count)
        if rms.isFinite, peak.isFinite, rms > 0.003, peak > 0 {
            var gain = min(2.5, 0.12 / rms, 0.9 / peak)
            if gain > 1 { vDSP_vsmul(samples, 1, &gain, samples, 1, count) }
        }
        buffer.frameLength = AVAudioFrameCount(frames)
        return buffer
    }
}

/// Turns the computer's WAV, as it arrives, into short buffers that can play at once.
/// The loudness is set from the first piece, the way `pcm` sets it for a whole sentence,
/// and only ever lowered after, so a louder later word never clips.
struct NaturalVoiceStreamDecoder {
    private var pending: [UInt8] = []
    private var format: (code: Int, channels: Int, rate: Int, bits: Int)?
    private var inData = false
    private var gain: Float?
    private var started = false

    /// The audio ready so far, or nil while there is not enough of it; `flush` takes whatever is left.
    mutating func feed(_ bytes: [UInt8], flush: Bool = false) -> AVAudioPCMBuffer? {
        pending.append(contentsOf: bytes)
        if !inData, !readHeader() { return nil }
        guard let format else { return nil }
        let stride = format.bits / 8 * format.channels
        guard stride > 0 else { return nil }
        let available = pending.count / stride
        let wanted = format.rate * (started ? 10 : 15) / 100
        guard available > 0, flush || available >= wanted else { return nil }
        guard let out = AVAudioFormat(standardFormatWithSampleRate: Double(format.rate), channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: AVAudioFrameCount(available)),
              let samples = buffer.floatChannelData?[0] else { return nil }
        for frame in 0..<available {
            let at = frame * stride
            switch (format.code, format.bits) {
            case (3, 32):
                let bits = UInt32(pending[at]) | UInt32(pending[at + 1]) << 8 | UInt32(pending[at + 2]) << 16 | UInt32(pending[at + 3]) << 24
                samples[frame] = Float(bitPattern: bits)
            case (1, 16):
                samples[frame] = Float(Int16(bitPattern: UInt16(pending[at]) | UInt16(pending[at + 1]) << 8)) / 32_768
            default:
                return nil
            }
        }
        pending.removeFirst(available * stride)
        buffer.frameLength = AVAudioFrameCount(available)
        started = true
        louden(samples, count: vDSP_Length(available))
        return buffer
    }

    private mutating func louden(_ samples: UnsafeMutablePointer<Float>, count: vDSP_Length) {
        var peak: Float = 0
        vDSP_maxmgv(samples, 1, &peak, count)
        if gain == nil {
            var rms: Float = 0
            vDSP_rmsqv(samples, 1, &rms, count)
            if rms.isFinite, peak.isFinite, rms > 0.003, peak > 0 { gain = min(2.5, 0.12 / rms, 0.9 / peak) }
        }
        guard var current = gain, current > 1 else { return }
        if peak.isFinite, peak > 0, peak * current > 0.9 { current = max(1, 0.9 / peak); gain = current }
        vDSP_vsmul(samples, 1, &current, samples, 1, count)
    }

    private mutating func readHeader() -> Bool {
        guard pending.count >= 12 else { return false }
        guard pending[0...3] == [0x52, 0x49, 0x46, 0x46] else { pending.removeAll(); return false }
        func u16(_ i: Int) -> Int { Int(pending[i]) | Int(pending[i + 1]) << 8 }
        func u32(_ i: Int) -> Int { u16(i) | u16(i + 2) << 16 }
        var offset = 12
        while offset + 8 <= pending.count {
            let id = String(bytes: pending[offset..<offset + 4], encoding: .ascii)
            let size = u32(offset + 4)
            if id == "data" {
                guard format != nil else { return false }
                pending.removeFirst(offset + 8)
                inData = true
                return true
            }
            if id == "fmt " {
                guard pending.count >= offset + 24 else { return false }
                format = (u16(offset + 8), u16(offset + 10), u32(offset + 12), u16(offset + 22))
            }
            offset += 8 + size + (size & 1)
        }
        return false
    }
}

/// Pocket TTS reads digits poorly, so numbers are written out as words before a sentence is spoken:
/// "6.200 pasos" → "seis mil doscientos pasos", "10:30" → "diez y treinta", "90 %" → "noventa por ciento", "$25" → "veinticinco dólares".
enum SpokenNumbers {
    static func words(_ text: String, language: String) -> String {
        let es = language == "es"
        let locale = Locale(identifier: es ? "es" : "en")
        let speller = NumberFormatter()
        speller.locale = locale
        speller.numberStyle = .spellOut
        func say(_ value: Double) -> String { speller.string(from: NSNumber(value: value)) ?? String(value) }
        var out = text
        // Times: 10:30, 7:05
        out = replace(out, #"\b([01]?\d|2[0-3]):([0-5]\d)\b"#) { groups in
            let hour = Double(groups[1]) ?? 0, minute = Double(groups[2]) ?? 0
            if minute == 0 { return say(hour) }
            return es ? "\(say(hour)) y \(say(minute))" : "\(say(hour)) \(minute < 10 ? "oh " : "")\(say(minute))"
        }
        // Money: $25, $1,200.50
        out = replace(out, #"\$\s?(\d[\d.,]*)"#) { groups in
            guard let value = number(groups[1], es: es) else { return groups[0] }
            return "\(say(value)) \(es ? (value == 1 ? "dólar" : "dólares") : (value == 1 ? "dollar" : "dollars"))"
        }
        // Percent: 90 %, 3.5%
        out = replace(out, #"(\d[\d.,]*)\s?%"#) { groups in
            guard let value = number(groups[1], es: es) else { return groups[0] }
            return "\(say(value)) \(es ? "por ciento" : "percent")"
        }
        // Any other number: 6.200, 6,200, 3,5, 2026, 72
        out = replace(out, #"(?<![\w])\d[\d.,]*\d|(?<![\w.,])\d(?![\w])"#) { groups in
            guard let value = number(groups[0], es: es) else { return groups[0] }
            return say(value)
        }
        return out
    }

    /// "6.200" and "6,200" are six thousand two hundred; "3,5" and "3.5" are three and a half.
    static func number(_ raw: String, es: Bool) -> Double? {
        var digits = raw.trimmingCharacters(in: CharacterSet(charactersIn: ".,"))
        let separators = digits.filter { $0 == "." || $0 == "," }
        if separators.isEmpty { return Double(digits) }
        let kinds = Set(separators)
        if kinds.count == 2 {
            let decimal: Character = digits.lastIndex(of: ".")! > digits.lastIndex(of: ",")! ? "." : ","
            digits = digits.filter { $0.isNumber || $0 == decimal }.replacingOccurrences(of: ",", with: ".")
            return Double(digits)
        }
        let separator = separators.first!
        let groups = digits.split(separator: separator)
        let thousands = groups.dropFirst().allSatisfy { $0.count == 3 } && (groups.count > 2 || groups.first!.count <= 3)
        if thousands { return Double(digits.filter(\.isNumber)) }
        return Double(digits.replacingOccurrences(of: ",", with: "."))
    }

    private static func replace(_ text: String, _ pattern: String, _ make: ([String]) -> String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
        var result = text
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
            let groups = (0..<match.numberOfRanges).map { index -> String in
                guard let range = Range(match.range(at: index), in: text) else { return "" }
                return String(text[range])
            }
            guard let whole = Range(match.range, in: result) else { continue }
            result.replaceSubrange(whole, with: make(groups))
        }
        return result
    }
}
