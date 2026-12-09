// A bot's widget (kind "widget"), drawn as desktop's WidgetMessage does:
// a rounded surface with the root's title and caption, its nodes, and the
// root's confirm/cancel buttons. Fields are filled here and a press goes to
// the computer as `widgetAction`, which validates it.
import SwiftUI
import CompanionCore

@MainActor
final class WidgetForm: ObservableObject {
    @Published var values: [String: WidgetFieldValue] = [:]
    @Published var other: [String: String] = [:]
    @Published var sending: String?
    @Published var sentLabel: String?
    @Published var error: String?

    init(root: WidgetNode) {
        for node in root.all where node.isField {
            if let name = node.string("name"), let value = node.initialValue { values[name] = value }
        }
    }

    func text(_ name: String) -> Binding<String> {
        Binding(get: { if case let .text(t) = self.values[name] { t } else { "" } },
                set: { self.values[name] = .text($0) })
    }

    func bool(_ name: String) -> Binding<Bool> {
        Binding(get: { if case let .bool(b) = self.values[name] { b } else { false } },
                set: { self.values[name] = .bool($0) })
    }
}

struct WidgetCardView: View {
    let message: Message
    let payload: WidgetPayload
    let botId: String?
    let isRoom: Bool
    let actions: TranscriptActions
    @Environment(\.openURL) private var openURL
    @StateObject private var form: WidgetForm

    init(message: Message, payload: WidgetPayload, botId: String?, isRoom: Bool, actions: TranscriptActions) {
        self.message = message; self.payload = payload; self.botId = botId; self.isRoom = isRoom; self.actions = actions
        _form = StateObject(wrappedValue: WidgetForm(root: payload.root))
    }

    var body: some View {
        let root = payload.root
        if let settled = payload.settledLabel ?? form.sentLabel {
            AskSettledLine(tone: .done, lead: root.string("title") ?? "", rest: settled)
        } else {
            let targets = payload.pressTargets
            VStack(alignment: .leading, spacing: 10) {
                if root.string("title") != nil || root.string("caption") != nil {
                    VStack(alignment: .leading, spacing: 2) {
                        if let title = root.string("title") {
                            Text(title).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                        }
                        if let caption = root.string("caption") {
                            Text(caption).font(.system(size: 13)).foregroundStyle(.secondary)
                        }
                    }
                }
                WidgetNodes(nodes: root.children, env: env(targets))
                if payload.rootButton("confirm") != nil || payload.rootButton("cancel") != nil {
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        if let cancel = payload.rootButton("cancel"), let target = targets["cancel"] {
                            AskChipButton(title: cancel, busy: form.sending == "cancel") { press(target) }
                                .disabled(!canPress)
                        }
                        if let confirm = payload.rootButton("confirm"), let target = targets["confirm"] {
                            AskChipButton(title: confirm, primary: true, busy: form.sending == "confirm") { press(target) }
                                .disabled(!canPress)
                        }
                    }
                }
                if let error = form.error {
                    Text(error).font(.system(size: 13)).foregroundStyle(.red)
                }
            }
            .padding(16)
            .frame(maxWidth: 560, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(uiColor: .secondarySystemBackground)))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(.quaternary, lineWidth: 0.5))
        }
    }

    /// Security: a room is view-only, so nobody's press speaks for the others.
    private var canPress: Bool { !isRoom && botId != nil && form.sending == nil }

    private func env(_ targets: [String: WidgetPressTarget]) -> WidgetEnv {
        WidgetEnv(form: form, targets: targets, canPress: canPress, press: { node in
            if let url = node.url {
                openURL(url)
            } else if let target = node.threadTarget {
                actions.openThread(ThreadRef(botId: target.botId, threadId: target.threadId, title: node.string("label") ?? ""))
            } else if let target = targets[node.id] {
                press(target)
            }
        })
    }

    private func press(_ target: WidgetPressTarget) {
        guard canPress, let botId else { return }
        var values: [String: Any] = [:]
        for name in target.scope { if let value = form.values[name] { values[name] = value.json } }
        let other = form.other.filter { target.scope.contains($0.key) && !$0.value.isEmpty }
        form.sending = target.ref
        form.error = nil
        Task { @MainActor in
            defer { form.sending = nil }
            do {
                try await actions.pressWidget(botId: botId, messageId: message.id, ref: target.ref, rev: payload.rev, values: values, other: other)
                if target.settles { form.sentLabel = target.label }
            } catch {
                form.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}

struct WidgetEnv {
    let form: WidgetForm
    let targets: [String: WidgetPressTarget]
    let canPress: Bool
    let press: (WidgetNode) -> Void
}

private struct WidgetNodes: View {
    let nodes: [WidgetNode]
    let env: WidgetEnv

    var body: some View {
        ForEach(nodes) { node in
            WidgetNodeView(node: node, env: env)
        }
    }
}

private struct WidgetNodeView: View {
    let node: WidgetNode
    let env: WidgetEnv
    @ObservedObject private var form: WidgetForm

    init(node: WidgetNode, env: WidgetEnv) {
        self.node = node; self.env = env; form = env.form
    }

    var body: some View {
        switch node.type {
        case "Row", "Box" where node.string("direction") == "row":
            HStack(alignment: verticalAlignment, spacing: gap(8)) {
                WidgetNodes(nodes: node.children, env: env)
            }
        case "ListView" where node.string("name") != nil:
            choiceList
        case "Col", "Box", "Form", "ListView":
            VStack(alignment: .leading, spacing: gap(node.type == "ListView" ? 4 : 6)) {
                WidgetNodes(nodes: node.children, env: env)
            }
            .frame(maxWidth: (node.number("flex") ?? 0) > 0 ? .infinity : nil, alignment: .leading)
        case "ListViewItem":
            let row = HStack(spacing: 10) { WidgetNodes(nodes: node.children, env: env) }
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            if env.targets[node.id] != nil || node.url != nil || node.threadTarget != nil {
                Button { env.press(node) } label: { row }.buttonStyle(.plain).disabled(!env.canPress && node.url == nil && node.threadTarget == nil)
            } else {
                row
            }
        case "Title":
            styled(Text(node.string("value") ?? ""), size: titleSize, weight: .semibold)
        case "Text":
            styled(Text(node.string("value") ?? ""), size: textSize, weight: weight ?? .regular)
        case "Caption", "Label":
            styled(Text(node.string("value") ?? ""), size: 13, weight: weight ?? .regular, color: .secondary)
        case "Markdown":
            Text(LocalizedStringKey(node.string("value") ?? "")).font(.system(size: 14))
        case "Badge":
            Text(node.string("label") ?? "")
                .font(.system(size: 12, weight: .medium))
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(Capsule().fill((ink ?? .secondary).opacity(0.14)))
                .foregroundStyle(ink ?? .secondary)
        case "Button":
            let local = node.url != nil || node.threadTarget != nil
            let enabled = local || (env.targets[node.id] != nil && env.canPress)
            Button { env.press(node) } label: {
                HStack(spacing: 5) {
                    if form.sending == node.id { ProgressView().controlSize(.mini) }
                    Text(node.string("label") ?? "")
                }
                .font(.system(size: 14, weight: .medium))
                .padding(.horizontal, 12).padding(.vertical, 6)
                .frame(maxWidth: node.props["block"] == .bool(true) ? .infinity : nil)
                .foregroundStyle(node.string("style") == "primary" ? Color.white : Color.primary)
                .background(Capsule().fill(node.string("style") == "primary" ? Color.accentColor : Color.secondary.opacity(0.12)))
            }
            .buttonStyle(.plain)
            .disabled(!enabled)
            .opacity(enabled ? 1 : 0.5)
        case "Input", "Textarea", "Select", "RadioGroup", "Checkbox", "DatePicker", "TimePicker", "DayPicker":
            field.disabled(node.disabled || !env.canPress)
        case "Divider":
            Divider()
        case "Spacer":
            Spacer(minLength: node.number("minSize") ?? 0)
        case "Progress":
            VStack(alignment: .leading, spacing: 4) {
                if let label = node.string("label") { Text(label).font(.system(size: 13)).foregroundStyle(.secondary) }
                ProgressView(value: min(max(node.number("value") ?? 0, 0), 1))
            }
        case "Image":
            if let src = node.string("src"), let url = URL(string: src), url.scheme == "https" {
                AsyncImage(url: url) { image in image.resizable().scaledToFit() } placeholder: { Color.secondary.opacity(0.1) }
                    .frame(maxHeight: 200)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityLabel(node.string("alt") ?? "")
            }
        case "Icon":
            Image(systemName: "circle.fill").font(.system(size: 6)).foregroundStyle(ink ?? .secondary)
        case "Table":
            VStack(alignment: .leading, spacing: 4) {
                ForEach(node.children) { row in
                    HStack(spacing: 12) {
                        ForEach(row.children) { cell in
                            Text(cell.inlineText).font(.system(size: 13)).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
        default:
            let line = node.inlineText
            if !line.isEmpty { Text(line).font(.system(size: 14)).foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder private var field: some View {
        let name = node.string("name") ?? ""
        let placeholder = node.string("placeholder") ?? ""
        switch node.type {
        case "Input":
            TextField(placeholder, text: form.text(name))
                .textFieldStyle(.roundedBorder)
                .font(.system(size: 14))
        case "Textarea":
            TextField(placeholder, text: form.text(name), axis: .vertical)
                .lineLimit(3...6)
                .textFieldStyle(.roundedBorder)
                .font(.system(size: 14))
        case "Checkbox":
            Toggle(node.string("label") ?? name, isOn: form.bool(name))
                .font(.system(size: 14))
                .toggleStyle(.switch)
        case "Select":
            Picker(placeholder.isEmpty ? name : placeholder, selection: form.text(name)) {
                if case .text("") = form.values[name] { Text(placeholder.isEmpty ? "—" : placeholder).tag("") }
                ForEach(node.options, id: \.value) { option in Text(option.label).tag(option.value) }
            }
            .pickerStyle(.menu)
            .font(.system(size: 14))
            otherField(name)
        case "RadioGroup":
            VStack(alignment: .leading, spacing: 6) {
                ForEach(node.options, id: \.value) { option in
                    Button {
                        form.values[name] = .text(option.value)
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: form.values[name] == .text(option.value) ? "largecircle.fill.circle" : "circle")
                                .foregroundStyle(Color.accentColor)
                            Text(option.label).foregroundStyle(.primary)
                        }
                        .font(.system(size: 14))
                    }
                    .buttonStyle(.plain)
                }
            }
            otherField(name)
        case "DatePicker":
            DatePicker(placeholder.isEmpty ? name : placeholder, selection: dateBinding(name, format: "yyyy-MM-dd"), displayedComponents: .date)
                .font(.system(size: 14))
        case "TimePicker":
            DatePicker(placeholder.isEmpty ? name : placeholder, selection: dateBinding(name, format: "HH:mm"), displayedComponents: .hourAndMinute)
                .font(.system(size: 14))
        case "DayPicker":
            dayPicker(name)
        default:
            EmptyView()
        }
    }

    /// `widgetTakesOther`: a choice that also takes the person's own words.
    @ViewBuilder private func otherField(_ name: String) -> some View {
        if node.props["allowOther"] == .bool(true) {
            TextField(String(localized: "Other"), text: Binding(get: { form.other[name] ?? "" }, set: {
                form.other[name] = $0
                if !$0.isEmpty { form.values[name] = .text("") }
            }))
            .textFieldStyle(.roundedBorder)
            .font(.system(size: 14))
        }
    }

    private var choiceList: some View {
        let name = node.string("name") ?? ""
        return VStack(alignment: .leading, spacing: 2) {
            ForEach(node.children) { row in
                let value = row.string("value") ?? row.id
                Button {
                    form.values[name] = .text(value)
                } label: {
                    HStack(spacing: 10) {
                        WidgetNodes(nodes: row.children, env: env)
                        Spacer(minLength: 0)
                        if form.values[name] == .text(value) {
                            Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                        }
                    }
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!env.canPress)
            }
            otherField(name)
        }
    }

    private static let days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]

    private func dayPicker(_ name: String) -> some View {
        let picked = Set((form.text(name).wrappedValue).split(separator: ",").map(String.init))
        let symbols = Calendar.current.veryShortStandaloneWeekdaySymbols
        return HStack(spacing: 6) {
            ForEach(Array(Self.days.enumerated()), id: \.offset) { index, day in
                let on = picked.contains(day)
                Button {
                    var next = picked
                    if on { next.remove(day) } else { next.insert(day) }
                    form.values[name] = .text(Self.days.filter(next.contains).joined(separator: ","))
                } label: {
                    Text(symbols[(index + 1) % 7])
                        .font(.system(size: 13, weight: .medium))
                        .frame(width: 32, height: 32)
                        .foregroundStyle(on ? Color.white : Color.primary)
                        .background(Circle().fill(on ? Color.accentColor : Color.secondary.opacity(0.12)))
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func dateBinding(_ name: String, format: String) -> Binding<Date> {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = format
        return Binding(
            get: { formatter.date(from: form.text(name).wrappedValue) ?? Date() },
            set: { form.values[name] = .text(formatter.string(from: $0)) }
        )
    }

    private func gap(_ fallback: CGFloat) -> CGFloat { node.number("gap").map { CGFloat($0) } ?? fallback }

    private var verticalAlignment: VerticalAlignment {
        switch node.string("align") {
        case "start": .top
        case "end": .bottom
        default: .center
        }
    }

    private var titleSize: CGFloat {
        ["sm": 15, "md": 17, "lg": 20, "xl": 24, "2xl": 28, "3xl": 32][node.string("size") ?? "md"] ?? 17
    }

    private var textSize: CGFloat {
        ["xs": 12, "sm": 13, "md": 14, "lg": 16, "xl": 18][node.string("size") ?? "md"] ?? 14
    }

    private var weight: Font.Weight? {
        ["normal": .regular, "medium": .medium, "semibold": .semibold, "bold": .bold][node.string("weight") ?? ""]
    }

    private var ink: Color? {
        ["primary": .primary, "secondary": .secondary, "success": .green, "warning": .orange, "danger": .red][node.string("color") ?? ""]
    }

    private func styled(_ text: Text, size: CGFloat, weight: Font.Weight, color: Color = .primary) -> some View {
        text.font(.system(size: size, weight: weight))
            .foregroundStyle(ink ?? color)
            .fixedSize(horizontal: false, vertical: true)
    }
}
