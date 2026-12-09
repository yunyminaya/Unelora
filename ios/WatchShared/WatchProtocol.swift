import Foundation

/// What the iPhone shows the Apple Watch. No address or token ever crosses;
/// of each conversation only its last few lines, in short form.
struct WatchSnapshot: Codable, Equatable {
    struct Line: Codable, Equatable, Identifiable {
        let id: String
        let mine: Bool
        let icon: String?
        let text: String
    }

    struct Agent: Codable, Equatable, Identifiable {
        let id: String
        let name: String
        let color: String
        let working: Bool
        var lines: [Line] = []
    }

    struct Ask: Codable, Equatable, Identifiable {
        let id: String
        let threadId: String
        let agent: String
        let color: String
        let question: String
        let options: [String]
    }

    /// A paired server, by its name only, so the watch can pick whose coordinator to talk to.
    struct Computer: Codable, Equatable, Identifiable {
        let id: String
        let name: String
        let active: Bool
    }

    var paired = false
    var computers: [Computer]? = nil  // optional so a watch and a phone of different versions still decode
    var agents: [Agent] = []
    var asks: [Ask] = []
}

enum WatchCommand: Codable, Equatable {
    case send(text: String, agentId: String)
    case sendAll(text: String)
    case answer(requestId: String, threadId: String, choice: String)
    case useComputer(id: String)
    /// A free call turn: send what was dictated and wait for the agent's answer.
    case talk(text: String, agentId: String)
    /// One sentence of an answer in the computer's natural voice; the audio comes back under `WatchWire.audioKey`.
    case voice(text: String, language: String)
}

enum WatchResult: Codable, Equatable {
    case done(reached: Int, of: Int)
    case gone
    case failed
    /// The agent's answer to a `talk`, for the watch to read aloud.
    case reply(text: String)
    /// The natural voice for a `voice` command, as AAC under `WatchWire.audioKey` (kept out of JSON: a reply holds about 64 KB).
    case audio
}

enum WatchWire {
    static let key = "unelora"
    static let textLimit = 4_000
    static let audioKey = "audio"
    static let audioLimit = 60_000

    static func encode<T: Encodable>(_ value: T) -> [String: Any] {
        guard let data = try? JSONEncoder().encode(value) else { return [:] }
        return [key: data]
    }

    static func decode<T: Decodable>(_ type: T.Type, from message: [String: Any]) -> T? {
        (message[key] as? Data).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }
}
