// The two decisions Walkie mode makes that are worth testing without a
// microphone: when a sent turn has produced something to say back, and how
// a Markdown reply should sound.
//
// Walkie is hold-to-talk: you speak, the words go to one bot, and its answer
// is read aloud once the turn settles. Speaking a half-written answer would
// mean reading it twice, so the reply waits for the bot to stop — except a
// question card, which is the bot stopping *for you* and should be heard now.
import Foundation

public enum Walkie {
    /// What to say back after a turn, or nil while there is nothing yet.
    ///
    /// `baseline` is every message id the thread already had when you spoke;
    /// anything the bot added since is the reply. Your own words and tool
    /// activity are never read out.
    public static func settledReply(transcript: [Message], baseline: Set<String>, busy: Bool, language: String = "en") -> String? {
        let fresh = transcript.filter { $0.role == .bot && !baseline.contains($0.id) }
        if busy {
            return fresh.last(where: { $0.kind == .options }).flatMap { spoken($0, language: language) }
        }
        let parts = fresh.compactMap { spoken($0, language: language) }
        return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
    }

    /// Everything the bot has written back so far, while it may still be
    /// writing: only its words, so a free call can read each sentence as
    /// soon as it is complete.
    public static func liveReply(transcript: [Message], baseline: Set<String>) -> String? {
        let words = transcript
            .filter { $0.role == .bot && !baseline.contains($0.id) && ($0.kind == .text || $0.kind == .unknown) }
            .compactMap { $0.text?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return words.isEmpty ? nil : words.joined(separator: "\n\n")
    }

    /// How long a pause ends your turn: short once what you said sounds finished, long while it trails off
    /// ("y…", "que…", a comma), so a thinking pause is not cut. Apple's recognizer adds the punctuation.
    public static func endOfTurnPause(_ transcript: String) -> Duration {
        let said = transcript.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard let last = said.last else { return .milliseconds(2_200) }
        let words = said.split(whereSeparator: { $0.isWhitespace })
        let lastWord = words.last.map { String($0).trimmingCharacters(in: .punctuationCharacters) } ?? ""
        // Speech recognition puts a full stop after almost every pause, so a "." alone does not mean the person is done.
        if ",;:".contains(last) || trailing.contains(lastWord) { return .milliseconds(3_000) }
        if words.count < 3 { return .milliseconds(2_200) }
        if "?!".contains(last) { return .milliseconds(1_500) }
        // People stop to think mid-request; sending at a shorter pause cut them off and split one request into several.
        return .milliseconds(2_000)
    }

    /// How long to wait before listening again when the recognizer keeps ending the moment it starts,
    /// as it does without a network, so the call neither spins nor gives up.
    public static func listenAgainDelay(quickFailures: Int) -> Duration {
        guard quickFailures > 0 else { return .zero }
        return .milliseconds(min(5_000, 300 << min(quickFailures - 1, 5)))
    }

    private static let trailing: Set<String> = [
        "y", "e", "o", "u", "que", "pero", "porque", "de", "del", "la", "el", "los", "las", "un", "una", "a", "en",
        "con", "para", "por", "si", "como", "cuando", "mi", "tu", "su", "al", "eh", "este", "pues", "entonces",
        "and", "or", "but", "the", "an", "to", "of", "in", "on", "for", "with", "that", "because", "so", "if",
        "my", "your", "um", "uh", "like",
    ]

    /// Whether words the recognizer heard while the phone was talking are the phone's own voice coming back
    /// through its microphone, rather than the person cutting in.
    public static func isEcho(heard: String, said: [String]) -> Bool {
        let heardWords = plainWords(heard)
        guard !heardWords.isEmpty else { return false }
        let saidWords = Set(said.flatMap(plainWords))
        let matched = heardWords.filter(saidWords.contains).count
        return Double(matched) / Double(heardWords.count) >= 0.8
    }

    private static func plainWords(_ text: String) -> [String] {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map(String.init)
    }

    /// Where the last complete sentence of `text` ends, or nil.
    public static func sentenceEnd(in text: Substring) -> Substring.Index? {
        var end: Substring.Index?
        var index = text.startIndex
        while index < text.endIndex {
            let next = text.index(after: index)
            let c = text[index]
            if c == "\n" || ((".!?…".contains(c)) && (next == text.endIndex ? false : text[next].isWhitespace)) {
                end = next
            }
            index = next
        }
        return end
    }

    private static func spoken(_ message: Message, language: String) -> String? {
        switch message.kind {
        case .text, .unknown:
            let text = message.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return text.isEmpty ? nil : text
        case .options:
            guard let card = message.card else { return nil }
            // A held send is read as its headline and summary, never as
            // the JSON arguments behind it.
            let line = card.spokenLine
            return line.isEmpty ? nil : line
        case .secret:
            return language == "es"
                ? "Necesita una clave tuya. Abre el chat para escribirla."
                : "It needs a credential from you. Open the chat to enter it."
        case .routineRun:
            // The same line the roster shows: which routine, how it ended,
            // and the first thing it said. The full report is on screen.
            let line = message.routineRun?.previewLine ?? message.text ?? ""
            return line.isEmpty ? nil : line
        case .connector, .signin, .widget, .goalRun, .burst:
            let text = message.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return text.isEmpty ? nil : text
        case .activity, .screen, .digest, .compaction, .call, .app:
            return nil
        }
    }

    /// Markdown as it should sound: no symbols read aloud, links by their
    /// words, code blocks skipped, and a long answer cut at a sentence with a
    /// pointer to the chat rather than a minute of speech.
    public static func speakable(_ markdown: String, limit: Int = 600, language: String = "en") -> String {
        let spanish = language == "es"
        let codeOmitted = spanish ? "Código omitido." : "Code omitted."
        var text = replace(#"(?s)```.*?```"#, in: markdown, with: "\n\(codeOmitted)\n")
        text = replace(#"!?\[([^\]]*)\]\([^)]*\)"#, in: text, with: "$1")
        text = replace(#"https?://\S+"#, in: text, with: spanish ? "un enlace" : "a link")

        let spoken = Markdown.blocks(text).compactMap { utterance($0, codeOmitted: codeOmitted) }
        let joined = replace(#"\s+"#, in: spoken.joined(separator: " "), with: " ")
        return truncated(joined, limit: limit, pointer: spanish ? "El resto está en el chat." : "The rest is in the chat.")
    }

    private static func utterance(_ block: MarkdownBlock, codeOmitted: String) -> String? {
        switch block {
        case let .table(table):
            let lines = ([table.headers] + table.rows).compactMap { row -> String? in
                let words = row.map { plain($0) }.filter { !$0.isEmpty }
                return words.isEmpty ? nil : sentence(words.joined(separator: ", "))
            }
            return lines.isEmpty ? nil : lines.joined(separator: " ")
        case let .paragraph(text):
            guard !Markdown.delimiterParagraph(text) else { return nil }
            return sentence(piped(plain(text)))
        case let .heading(_, text), let .bullet(_, text), let .quote(text), let .ordered(_, _, text):
            return sentence(piped(plain(text)))
        case let .task(_, _, _, text):
            return sentence(piped(plain(text)))
        case .code:
            return codeOmitted
        case .rule:
            return nil
        }
    }

    /// Emphasis and code ticks, without touching pipes. List markers are
    /// already gone: the splitter consumed them.
    private static func plain(_ text: String) -> String {
        var line = text.replacingOccurrences(of: "**", with: "")
            .replacingOccurrences(of: "__", with: "")
            .replacingOccurrences(of: "~~", with: "")
            .replacingOccurrences(of: "`", with: "")
        line = replace(#"(?<!\w)[*_](.+?)[*_](?!\w)"#, in: line, with: "$1")
        return line.trimmingCharacters(in: .whitespaces)
    }

    /// Join pipe cells the way a table row is spoken. A line with no pipe is
    /// unchanged.
    private static func piped(_ text: String) -> String {
        guard text.contains("|") else { return text }
        let words = Markdown.cells(text).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return words.joined(separator: ", ")
    }

    private static func sentence(_ text: String) -> String? {
        var line = text.trimmingCharacters(in: .whitespaces.union(CharacterSet(charactersIn: ",")))
        guard !line.isEmpty else { return nil }
        if let last = line.last, !".!?:;".contains(last) { line += "." }
        return line
    }

    /// Split speakable text into utterances the computer will synthesize.
    /// The harness refuses anything over 500 characters, and a shorter first
    /// piece starts speaking sooner, so pieces break at sentences — or at
    /// words, for a sentence that is too long by itself.
    public static func utterances(_ text: String, limit: Int = 320, firstSentenceAlone: Bool = false) -> [String] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        var sentences: [String] = []
        trimmed.enumerateSubstrings(in: trimmed.startIndex..., options: .bySentences) { sentence, _, _, _ in
            let clean = sentence?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !clean.isEmpty { sentences.append(clean) }
        }
        if sentences.isEmpty { sentences = [trimmed] }

        var out: [String] = []
        var current = ""
        for piece in sentences.flatMap({ wrapped($0, limit: limit) }) {
            if current.isEmpty {
                if firstSentenceAlone, out.isEmpty {
                    out.append(piece)
                } else {
                    current = piece
                }
            } else if current.count + 1 + piece.count <= limit {
                current += " " + piece
            } else {
                out.append(current)
                current = piece
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }

    private static func wrapped(_ sentence: String, limit: Int) -> [String] {
        guard sentence.count > limit else { return [sentence] }
        var lines: [String] = []
        var line = ""
        for word in sentence.split(separator: " ").map(String.init) {
            var word = word
            while word.count > limit {
                if !line.isEmpty { lines.append(line); line = "" }
                lines.append(String(word.prefix(limit)))
                word = String(word.dropFirst(limit))
            }
            if line.isEmpty {
                line = word
            } else if line.count + 1 + word.count <= limit {
                line += " " + word
            } else {
                lines.append(line)
                line = word
            }
        }
        if !line.isEmpty { lines.append(line) }
        return lines
    }

    private static func truncated(_ text: String, limit: Int, pointer: String) -> String {
        guard text.count > limit else { return text }
        let head = String(text.prefix(limit))
        let sentenceEnd = head.lastIndex { ".!?".contains($0) }
        let cut: String
        if let sentenceEnd, head.distance(from: head.startIndex, to: sentenceEnd) > limit / 3 {
            cut = String(head[...sentenceEnd])
        } else if let space = head.lastIndex(of: " ") {
            cut = String(head[..<space]) + "…"
        } else {
            cut = head + "…"
        }
        return cut + " " + pointer
    }

    private static func replace(_ pattern: String, in text: String, with template: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines]) else { return text }
        let range = NSRange(text.startIndex..., in: text)
        return regex.stringByReplacingMatches(in: text, range: range, withTemplate: template)
    }
}
