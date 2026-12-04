import SwiftUI

enum OptionLabel {
    private static let quickReplies: Set = ["Show diff", "Run tests", "Explain steps", "What's next?"]

    static func quickReply(_ title: String) -> Text {
        quickReplies.contains(title) ? Text(LocalizedStringKey(title)) : Text(verbatim: title)
    }

    private static let fixed: Set = ["Allow", "Deny", "Always allow"]

    /// Only the harness's own permission words are translated; an agent's option is shown exactly as sent.
    static func text(_ option: String) -> Text {
        fixed.contains(option) ? Text(LocalizedStringKey(option)) : Text(verbatim: option)
    }
}
