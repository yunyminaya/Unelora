import Foundation

/// One line of the person's inbox, as `GET /api/inbox` lists it, newest first.
public struct InboxLine: Codable, Hashable, Identifiable, Sendable {
    public struct From: Codable, Hashable, Sendable {
        public var name: String
        public var botId: String?
    }

    public struct Origin: Codable, Hashable, Sendable {
        public var botId: String
        public var threadId: String
        public var title: String
        public var groupId: String?
    }

    public var id: String
    /// "message", "ask", "result" or "notice".
    public var kind: String
    /// "needs-you", "info" or "done".
    public var tab: String
    public var from: From
    public var origin: Origin?
    public var text: String
    /// Milliseconds since 1970.
    public var at: Double
    public var unread: Bool
    public var reason: String?

    public var waitsOnPerson: Bool { tab == "needs-you" }
    public var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

public struct InboxPage: Codable, Hashable, Sendable {
    public var rows: [InboxLine]
}

/// One saved notification, as `GET /api/notifications` lists it.
public struct NotificationEntry: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var kind: String
    public var botId: String
    public var botName: String
    public var threadId: String
    public var title: String
    public var body: String
    public var at: Double
    public var read: Bool
    public var groupId: String?

    public var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct NotificationFeed: Codable, Sendable {
    var notifications: [NotificationEntry]
}

/// What `POST /api/inbox/<line>/…` may do to one line.
public enum InboxMark: String, Sendable {
    case read, unread, done
}
