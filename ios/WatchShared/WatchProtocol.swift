import Foundation

/// What the iPhone shows the Apple Watch. No address, token or transcript ever crosses.
struct WatchSnapshot: Codable, Equatable {
    struct Agent: Codable, Equatable, Identifiable {
        let id: String
        let name: String
        let color: String
        let working: Bool
    }

    struct Ask: Codable, Equatable, Identifiable {
        let id: String
        let threadId: String
        let agent: String
        let color: String
        let question: String
        let options: [String]
    }

    var paired = false
    var agents: [Agent] = []
    var asks: [Ask] = []
}

enum WatchCommand: Codable, Equatable {
    case send(text: String, agentId: String)
    case sendAll(text: String)
    case answer(requestId: String, threadId: String, choice: String)
}

enum WatchResult: Codable, Equatable {
    case done(reached: Int, of: Int)
    case gone
    case failed
}

enum WatchWire {
    static let key = "unelora"
    static let textLimit = 4_000

    static func encode<T: Encodable>(_ value: T) -> [String: Any] {
        guard let data = try? JSONEncoder().encode(value) else { return [:] }
        return [key: data]
    }

    static func decode<T: Decodable>(_ type: T.Type, from message: [String: Any]) -> T? {
        (message[key] as? Data).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }
}
