import Foundation

/// One chat line as the Apple Watch draws it: who said it, an icon for a
/// card or picture, and its words.
public struct WatchLine: Equatable, Sendable {
    public let id: String
    public let mine: Bool
    public let icon: String?
    public let text: String
}

/// The last lines of a conversation, kept to what the chat itself shows
/// (desktop's rule with tool calls off), each in one short form.
public func watchLines(_ messages: [Message], limit: Int = 12, characters: Int = 280) -> [WatchLine] {
    let rows = transcriptRows(messages, detail: .hidden, foldsNarration: false)
    let shown: [Message] = rows.compactMap { if case let .message(message) = $0 { message } else { nil } }
    let lines: [WatchLine] = shown.compactMap { message in
        var text = previewText(of: message).trimmingCharacters(in: .whitespacesAndNewlines)
        if let words = message.tool.flatMap({ stoppedTurnWords(toolName: $0.name, stoppedBy: message.stoppedBy) }) { text = words }
        let pictures = message.attachments?.count ?? 0
        if text.isEmpty && pictures == 0 { return nil }
        if text.count > characters { text = String(text.prefix(characters - 1)) + "…" }
        return WatchLine(id: message.id, mine: message.role == .user, icon: icon(for: message, pictures: pictures), text: text)
    }
    return Array(lines.suffix(limit))
}

private func icon(for message: Message, pictures: Int) -> String? {
    switch message.kind {
    case .connector: return "powerplug"
    case .signin: return "person.badge.key"
    case .secret: return "key"
    case .call: return "phone"
    case .widget: return "rectangle.grid.1x2"
    case .app: return "macwindow"
    case .goalRun: return "target"
    case .burst: return "square.stack.3d.up"
    case .options: return "questionmark.bubble"
    case .screen: return "display"
    case .routineRun: return "clock.arrow.circlepath"
    case .compaction: return "square.3.layers.3d"
    case .activity: return "arrow.turn.down.right"
    default: return pictures > 0 ? "photo" : nil
    }
}
