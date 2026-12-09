import Foundation

/// The same step words desktop shows in its default mode
/// (`src/lib/tool-step-label.ts`), so a run reads alike on both.
private let stepWords: [String: String.LocalizationValue] = [
    "bash": "Run a command", "shell": "Run a command", "terminal": "Run a command",
    "run_command": "Run a command", "execute": "Run a command", "computer_exec": "Run a command",
    "read": "Read a file", "read_file": "Read a file", "view": "Read a file",
    "write": "Write a file", "create_file": "Write a file",
    "edit": "Edit a file", "multiedit": "Edit a file", "str_replace": "Edit a file",
    "apply_patch": "Edit a file", "notebookedit": "Edit a file",
    "delete": "Delete a file",
    "grep": "Search files", "glob": "Search files", "find": "Search files",
    "search": "Search files", "ls": "Search files",
    "websearch": "Search the web", "web_search": "Search the web",
    "webfetch": "Open a web page", "web_fetch": "Open a web page",
    "fetch": "Open a web page", "open_url": "Open a web page",
    "screenshot": "Look at the screen", "computer_screenshot": "Look at the screen",
    "click": "Use the screen", "type_text": "Use the screen", "press_key": "Use the screen",
    "scroll": "Use the screen", "computer_batch": "Use the screen",
    "todowrite": "Update the plan", "update_plan": "Update the plan",
    "task": "Hand a task to a helper", "agent": "Hand a task to a helper",
    "think": "Think",
    "list_bots": "Check the team",
    "trigger": "Manage automations", "trigger_info": "Check automations",
    "tool": "Use a tool", "other": "Use a tool", "mcp": "Use a tool",
]

private func sentence(_ words: String) -> String {
    let flat = words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard let first = flat.first else { return flat }
    return first.uppercased() + flat.dropFirst()
}

private func localized(_ key: String.LocalizationValue) -> String {
    String(localized: key, bundle: .main)
}

private let composioTool = try! Regex<(Substring, Substring)>("[A-Z][A-Z0-9]+_([A-Z0-9_]+)")

/// A Composio tool id such as `GMAIL_SEND_EMAIL` read as its action: "send email".
func composioActionPhrase(_ tool: String) -> String? {
    guard let match = tool.wholeMatch(of: composioTool) else { return nil }
    let phrase = String(match.1).replacingOccurrences(of: "_+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces).lowercased()
    return phrase.isEmpty ? nil : phrase
}

/// What one step did, in words: "Run a command", "Search the web".
public func toolStepLabel(_ tool: ToolActivity) -> String {
    if let label = tool.stepLabel, !label.isEmpty { return label }
    if let summary = tool.summary, !summary.isEmpty { return localized("Run a command") }
    let name = tool.name
    if name.contains(where: \.isWhitespace) { return name }
    let bare = name.replacingOccurrences(of: "^mcp__.+?__(?=.)", with: "", options: .regularExpression)
    if bare.range(of: "(?:^|_)browser_", options: [.regularExpression, .caseInsensitive]) != nil { return localized("Use the browser") }
    if let key = stepWords[bare.lowercased()] { return localized(key) }
    if let phrase = composioActionPhrase(bare) { return sentence(phrase) }
    let words = bare
        .replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
        .replacingOccurrences(of: "[_\\-.:]+", with: " ", options: .regularExpression)
        .lowercased()
    let worded = sentence(words)
    return worded.isEmpty ? localized("Use a tool") : worded
}

/// A folded run's one line, as desktop writes it: "4 steps · Read a file ×2, Search the web".
public func describeRun(_ tools: [ToolActivity]) -> String {
    var order: [String] = []
    var counts: [String: Int] = [:]
    for tool in tools {
        let name = toolStepLabel(tool)
        if counts[name] == nil { order.append(name) }
        counts[name, default: 0] += 1
    }
    let names = order.map { name in
        let count = counts[name] ?? 1
        return count > 1 ? "\(name) ×\(count)" : name
    }
    let maxNames = 3
    var shown = names.prefix(maxNames).joined(separator: ", ")
    if names.count > maxNames {
        shown += " " + String(localized: "+\(names.count - maxNames) more", bundle: .main)
    }
    return String(localized: "\(tools.count) steps · \(shown)", bundle: .main)
}
