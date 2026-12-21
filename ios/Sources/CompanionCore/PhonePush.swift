import Foundation

/// The APNs environment a device token belongs to. A token is valid in one only, and the computer must send to the
/// one the token came from.
public enum PhonePushEnvironment: String, Codable, Sendable {
    case production
    case sandbox

    /// An Xcode or ad-hoc build embeds its provisioning profile, which names the environment; an App Store or
    /// TestFlight build embeds none and is always production.
    public init(provisioningProfile: Data?) {
        guard let profile = provisioningProfile,
              let text = String(data: profile, encoding: .isoLatin1),
              let key = text.range(of: "<key>aps-environment</key>"),
              let open = text.range(of: "<string>", range: key.upperBound..<text.endIndex),
              let close = text.range(of: "</string>", range: open.upperBound..<text.endIndex)
        else {
            self = .production
            return
        }
        self = text[open.upperBound..<close.lowerBound] == "development" ? .sandbox : .production
    }
}

public enum PhonePushToken {
    /// The device token as the computer takes it: lowercase hex.
    public static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }
}

/// What the computer answers a registration with: whether it can wake this phone (`on`, `off`, `no-account`).
public struct PhonePushAnswer: Decodable, Sendable {
    public let push: String
}

struct PhonePushRegistration: Encodable {
    let platform = "apns"
    let token: String
    let environment: PhonePushEnvironment
}

extension NotificationTarget {
    /// The thread a tapped notification opens: a push carries its ids under `body`, one the app posted itself carries
    /// them at the top level.
    public init?(userInfo: [AnyHashable: Any]) {
        let nested = userInfo["body"] as? [String: Any] ?? userInfo["omb"] as? [String: Any]
        let botId = nested?["botId"] as? String ?? userInfo["botId"] as? String
        let threadId = nested?["threadId"] as? String ?? userInfo["threadId"] as? String
        self.init(botId: botId, threadId: threadId)
    }
}
