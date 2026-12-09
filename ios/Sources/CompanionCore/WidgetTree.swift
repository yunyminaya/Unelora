import Foundation

/// Any JSON value: a widget node's props are whatever the bot wrote.
public enum JSONValue: Codable, Hashable, Sendable {
    case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case let .string(s): try c.encode(s)
        case let .number(n): try c.encode(n)
        case let .bool(b): try c.encode(b)
        case let .object(o): try c.encode(o)
        case let .array(a): try c.encode(a)
        case .null: try c.encodeNil()
        }
    }

    public var string: String? { if case let .string(s) = self { return s }; return nil }
    public var number: Double? { if case let .number(n) = self { return n }; return nil }
    public var object: [String: JSONValue]? { if case let .object(o) = self { return o }; return nil }
    public var array: [JSONValue]? { if case let .array(a) = self { return a }; return nil }
}

/// One node of a widget (packages/phone-protocol/src/widget.ts `WidgetNode`).
public struct WidgetNode: Hashable, Sendable, Identifiable {
    public let type: String
    public let id: String
    public let children: [WidgetNode]
    public let props: [String: JSONValue]

    public init(_ value: [String: JSONValue], fallbackId: String = "n0") {
        type = value["type"]?.string ?? ""
        id = value["id"]?.string ?? fallbackId
        children = (value["children"]?.array ?? []).enumerated().compactMap { index, child in
            child.object.map { WidgetNode($0, fallbackId: "\(fallbackId).\(index)") }
        }
        props = value
    }

    public func string(_ key: String) -> String? {
        guard let text = props[key]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }

    public func number(_ key: String) -> Double? { props[key]?.number }

    /// The press a button makes: `open_url` and `open_thread` are handled on the device.
    public var action: (type: String, payload: [String: JSONValue])? {
        guard let action = props["onClickAction"]?.object, let type = action["type"]?.string else { return nil }
        return (type, action["payload"]?.object ?? [:])
    }

    /// The thread an `open_thread` press names; ids written by a bot, so only their shape is trusted.
    public var threadTarget: (botId: String, threadId: String)? {
        guard let action, action.type == "open_thread",
              let botId = action.payload["botId"]?.string, let threadId = action.payload["threadId"]?.string,
              botId.wholeMatch(of: threadIdShape) != nil, threadId.wholeMatch(of: threadIdShape) != nil else { return nil }
        return (botId, threadId)
    }

    public var url: URL? {
        guard let action, action.type == "open_url", let raw = action.payload["url"]?.string,
              let url = URL(string: raw), ["https", "http"].contains(url.scheme?.lowercased() ?? "") else { return nil }
        return url
    }

    /// The node read as one line, as `inlineText` in widget-text.ts.
    public var inlineText: String {
        switch type {
        case "Text", "Title", "Caption", "Label": return string("value") ?? ""
        case "Markdown": return (string("value") ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        case "Badge": return string("label") ?? ""
        case "Button": return string("label").map { "[\($0)]" } ?? ""
        case "Image": return string("alt").map { "[image: \($0)]" } ?? "[image]"
        case "Progress": return [string("label"), "\(Int(((number("value") ?? 0) * 100).rounded()))%"].compactMap { $0 }.joined(separator: " ")
        case "Checkbox": return "[ ] \(string("label") ?? string("name") ?? "")"
        case "Select", "RadioGroup":
            let options = (props["options"]?.array ?? []).prefix(6).compactMap { $0.object?["label"]?.string }
            return "(\(options.joined(separator: " / ")))"
        case "Input", "Textarea", "DatePicker", "TimePicker", "DayPicker": return "[\(string("placeholder") ?? string("name") ?? "")]"
        default: return children.map(\.inlineText).filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }
}

public extension WidgetNode {
    static let fieldTypes: Set<String> = ["Select", "DatePicker", "TimePicker", "DayPicker", "Checkbox", "RadioGroup", "Input", "Textarea"]

    var isField: Bool { Self.fieldTypes.contains(type) && string("name") != nil }

    var options: [(label: String, value: String)] {
        (props["options"]?.array ?? []).compactMap { option in
            guard let object = option.object, let label = object["label"]?.string else { return nil }
            return (label, object["value"]?.string ?? label)
        }
    }

    var disabled: Bool { props["disabled"] == .bool(true) }

    /// The value a field starts with, as the server reads it back.
    var initialValue: WidgetFieldValue? {
        guard let name = string("name"), !name.isEmpty else { return nil }
        if type == "Checkbox" { return .bool(props["defaultChecked"] == .bool(true)) }
        return .text(props["defaultValue"]?.string ?? "")
    }

    /// Every node under this one, itself first.
    var all: [WidgetNode] { [self] + children.flatMap(\.all) }
}

public enum WidgetFieldValue: Hashable, Sendable {
    case text(String), bool(Bool)
    public var json: Any { switch self { case let .text(t): t; case let .bool(b): b } }
}

/// One thing a person can press that the bot answers (`widgetActions`, minus the client-side ones).
public struct WidgetPressTarget: Hashable, Sendable {
    public let ref: String
    public let label: String
    /// The fields whose values go with the press: the nearest Form, else the whole widget.
    public let scope: [String]
    public let settles: Bool
}

private let clientActions: Set<String> = ["open_url", "open_thread", "open_phone_pairing"]

private let threadIdShape = try! Regex("[\\w-]{1,128}")

/// A widget message's payload (`kind: "widget"`, wire field `widget`).
public struct WidgetPayload: Codable, Hashable, Sendable {
    public let root: WidgetNode
    /// The answer a one-shot widget already took: it folds to this line.
    public let settledLabel: String?

    public let rev: Int

    public init(from decoder: Decoder) throws {
        let value = try JSONValue(from: decoder).object ?? [:]
        root = WidgetNode(value["root"]?.object ?? [:])
        settledLabel = value["settled"]?.object?["label"]?.string
        rev = Int(value["rev"]?.number ?? 0)
    }

    /// The root's `confirm` and `cancel` buttons, drawn under the card.
    public func rootButton(_ key: String) -> String? {
        guard let spec = root.props[key]?.object, spec["action"]?.object != nil else { return nil }
        return spec["label"]?.string
    }

    /// `collectActions` in widget.ts, for the presses the phone sends.
    public var pressTargets: [String: WidgetPressTarget] {
        var found: [String: WidgetPressTarget] = [:]
        let rootFields = root.all.filter(\.isField).compactMap { $0.string("name") }
        func walk(_ node: WidgetNode, form: WidgetNode?) {
            let form = node.type == "Form" ? node : form
            if node.type == "Button", !node.disabled {
                let own = node.props["onClickAction"]?.object
                let submitted = node.props["submit"] == .bool(true) ? form?.props["onSubmitAction"]?.object : nil
                if let action = own ?? submitted, let type = action["type"]?.string, !clientActions.contains(type) {
                    let scope = form.map { $0.all.filter(\.isField).compactMap { $0.string("name") } } ?? rootFields
                    found[node.id] = WidgetPressTarget(ref: node.id, label: node.string("label") ?? "", scope: scope,
                                                       settles: node.props["submit"] == .bool(true))
                }
            } else if node.type == "ListViewItem", let type = node.props["onClickAction"]?.object?["type"]?.string, !clientActions.contains(type) {
                found[node.id] = WidgetPressTarget(ref: node.id, label: node.inlineText, scope: [], settles: false)
            }
            node.children.forEach { walk($0, form: form) }
        }
        walk(root, form: nil)
        for key in ["confirm", "cancel"] {
            if let label = rootButton(key) {
                found[key] = WidgetPressTarget(ref: key, label: label, scope: key == "cancel" ? [] : rootFields, settles: true)
            }
        }
        return found
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        var value: [String: JSONValue] = ["v": .number(1), "root": .object(root.props)]
        if let settledLabel { value["settled"] = .object(["label": .string(settledLabel)]) }
        value["rev"] = .number(Double(rev))
        try c.encode(value)
    }
}
