// Desktop's GoalRunCard, BurstCard, AppMessage and HandoffStatusChip, drawn
// for the phone with the same words and states.
import SwiftUI
import WebKit
import CompanionCore

private func compact(_ value: String?, _ limit: Int) -> String {
    let clean = (value ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return clean.count > limit ? String(clean.prefix(limit - 1)).trimmingCharacters(in: .whitespaces) + "…" : clean
}

private func failure(_ error: Error) -> String {
    (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
}

/// `GoalRunCard`: a goal-driven run's progress receipt.
struct GoalRunCardView: View {
    let run: GoalRunCardData
    let solo: Bool

    var body: some View {
        let turns = run.status == "working"
            ? String(localized: "Turn \(min(run.turnCount + 1, max(run.maxTurns, 1))) of \(run.maxTurns)")
            : (run.turnCount == 1 ? String(localized: "1 turn") : String(localized: "\(run.turnCount) turns"))
        HStack(alignment: .top, spacing: 12) {
            icon
                .frame(width: 32, height: 32)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.secondary.opacity(0.1)))
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(compact(run.goal, 180).isEmpty ? String(localized: "Group goal") : compact(run.goal, 180))
                        .font(.system(size: 14, weight: .semibold))
                        .lineLimit(1)
                    Text(statusText).font(.system(size: 12, weight: .medium)).foregroundStyle(tone)
                }
                if let detail = run.detail, !detail.isEmpty {
                    Text(compact(detail, 280)).font(.system(size: 13)).foregroundStyle(.secondary).lineLimit(2)
                }
                Text(solo ? "\(run.coordinatorName) · \(turns)" : String(localized: "\(run.coordinatorName) is coordinating · \(turns)"))
                    .font(.system(size: 12))
                    .foregroundStyle(.tertiary)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: 560, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(uiColor: .secondarySystemGroupedBackground)))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(tone.opacity(0.3), lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    private var statusText: String {
        switch run.status {
        case "completed": String(localized: "Completed")
        case "needs-input": String(localized: "Needs your answer")
        case "blocked": String(localized: "Blocked")
        case "limit-reached": String(localized: "Turn limit reached")
        case "paused": String(localized: "Paused")
        case "stopped": String(localized: "Stopped")
        case "failed": String(localized: "Failed")
        default: String(localized: "Working")
        }
    }

    private var tone: Color {
        switch run.status {
        case "completed": .green
        case "needs-input", "blocked", "limit-reached", "paused": .orange
        case "stopped": .secondary
        case "failed": .red
        default: .accentColor
        }
    }

    @ViewBuilder private var icon: some View {
        switch run.status {
        case "working": ProgressView().controlSize(.small)
        case "completed": Image(systemName: "checkmark.circle").foregroundStyle(.green)
        case "needs-input": Image(systemName: "hand.raised").foregroundStyle(.orange)
        case "stopped": Image(systemName: "stop").foregroundStyle(.secondary)
        case "failed": Image(systemName: "xmark.circle").foregroundStyle(.red)
        default: Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
        }
    }
}

/// `BurstCard`: a preview until Run, then one progress card.
struct BurstCardView: View {
    let card: BurstCardData
    let botId: String?
    let actions: TranscriptActions
    @State private var busy = false
    @State private var error: String?
    @State private var open = false
    @State private var rows: [BurstChildRow] = []

    var body: some View {
        let preview = card.phase == "preview"
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if card.phase == "running" || card.phase == "merging" { ProgressView().controlSize(.mini) }
                Text(String(localized: "Burst: \(compact(card.task, 120))"))
                    .font(.system(size: 14, weight: .semibold))
                    .lineLimit(1)
            }
            if preview {
                Text(String(localized: "\(card.total) tasks · \(card.modelName) · \(card.parallel) at a time · about \(card.estimateMinutes) min"))
                    .font(.system(size: 12)).foregroundStyle(.secondary)
                if !card.sample.isEmpty {
                    Text(card.sample.joined(separator: " · ") + (card.total > card.sample.count ? " · " + String(localized: "+\(card.total - card.sample.count) more") : ""))
                        .font(.system(size: 12)).foregroundStyle(.tertiary).lineLimit(1)
                }
                if let limit = card.taskLimit, card.requested > card.total {
                    Text(String(localized: "\(card.total) of the \(card.requested) tasks will run: this plan runs up to \(limit) per burst."))
                        .font(.system(size: 12)).foregroundStyle(.secondary)
                }
            } else {
                Text(headline).font(.system(size: 12)).foregroundStyle(.secondary)
                let parts = [
                    card.counts.running > 0 ? String(localized: "\(card.counts.running) running") : nil,
                    card.counts.queued > 0 ? String(localized: "\(card.counts.queued) waiting") : nil,
                    card.counts.failed > 0 ? String(localized: "\(card.counts.failed) failed") : nil,
                ].compactMap { $0 }
                if !parts.isEmpty { Text(parts.joined(separator: " · ")).font(.system(size: 12)).foregroundStyle(.secondary) }
                if !card.failed.isEmpty {
                    let names = card.failed.map(\.title).joined(separator: ", ")
                    Text(card.failedMore.map { String(localized: "Not finished: \(names) and \($0) more") } ?? String(localized: "Not finished: \(names)"))
                        .font(.system(size: 12)).foregroundStyle(.red)
                }
            }
            if let error { Text(error).font(.system(size: 12)).foregroundStyle(.red) }
            if botId != nil {
                HStack(spacing: 8) {
                    if preview {
                        AskChipButton(title: String(localized: "Run"), primary: true, busy: busy) { press("run") }
                        AskChipButton(title: String(localized: "Cancel")) { press("cancel") }
                    } else {
                        AskChipButton(title: open ? String(localized: "Hide tasks") : String(localized: "Show tasks"),
                                      systemImage: open ? "chevron.up" : "chevron.down") { toggle() }
                        if card.counts.failed > 0 && (card.phase == "running" || card.phase == "done") {
                            AskChipButton(title: String(localized: "Retry failed"), busy: busy) { press("retry") }
                        }
                        if card.phase == "running" || card.phase == "merging" {
                            AskChipButton(title: String(localized: "Cancel all")) { press("cancel") }
                        }
                    }
                }
                .padding(.top, 4)
                .disabled(busy)
            }
            if open {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(rows) { row in
                        let line = HStack(spacing: 6) {
                            rowIcon(row.status).frame(width: 14)
                            Text(row.title).font(.system(size: 13)).lineLimit(1)
                            Spacer(minLength: 4)
                            Text(rowStatus(row.status)).font(.system(size: 12)).foregroundStyle(.tertiary)
                        }
                        if let threadId = row.threadId, let botId {
                            Button { actions.openThread(ThreadRef(botId: botId, threadId: threadId, title: row.title)) } label: { line }
                                .buttonStyle(.plain)
                        } else {
                            line
                        }
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: 560, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(uiColor: .secondarySystemGroupedBackground)))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(.quaternary, lineWidth: 0.5))
        .task(id: "\(card.phase):\(card.counts.done):\(card.counts.running):\(card.counts.failed)") {
            if open { await load() }
        }
    }

    private var headline: String {
        switch card.phase {
        case "merging": String(localized: "Writing one result…")
        case "done": String(localized: "Done") + " · " + String(localized: "\(card.counts.done) of \(card.total) done")
        case "cancelled": String(localized: "Cancelled")
        default: String(localized: "\(card.counts.done) of \(card.total) done")
        }
    }

    private func rowStatus(_ status: String) -> String {
        switch status {
        case "running": String(localized: "Running")
        case "done": String(localized: "Done")
        case "failed": String(localized: "Failed")
        case "cancelled": String(localized: "Cancelled")
        default: String(localized: "Waiting")
        }
    }

    @ViewBuilder private func rowIcon(_ status: String) -> some View {
        switch status {
        case "running": ProgressView().controlSize(.mini)
        case "done": Image(systemName: "checkmark.circle").font(.system(size: 12)).foregroundStyle(.green)
        case "failed": Image(systemName: "xmark.circle").font(.system(size: 12)).foregroundStyle(.red)
        case "cancelled": Image(systemName: "stop").font(.system(size: 11)).foregroundStyle(.tertiary)
        default: Image(systemName: "circle.dashed").font(.system(size: 12)).foregroundStyle(.tertiary)
        }
    }

    private func toggle() {
        open.toggle()
        if open { Task { await load() } }
    }

    private func load() async {
        if let view = try? await actions.burstView(burstId: card.burstId) { rows = view.children }
    }

    private func press(_ action: String) {
        busy = true
        error = nil
        Task { @MainActor in
            defer { busy = false }
            do { try await actions.burstAction(burstId: card.burstId, action: action) } catch { self.error = failure(error) }
        }
    }
}

/// `AppMessage`: a page the bot made. The phone opens it full screen, view-only.
struct AppCardView: View {
    let message: Message
    let app: AppCardData
    let actions: TranscriptActions
    @State private var showing = false

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "macwindow")
                .font(.system(size: 15))
                .foregroundStyle(Color.accentColor)
                .frame(width: 32, height: 32)
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.accentColor.opacity(0.12)))
            VStack(alignment: .leading, spacing: 2) {
                Text(app.title.isEmpty ? (message.text ?? "") : app.title)
                    .font(.system(size: 14, weight: .semibold))
                    .lineLimit(1)
                if let blocked = blockedText {
                    Text(blocked).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(2)
                }
            }
            Spacer(minLength: 4)
            if app.hasDocument {
                AskChipButton(title: String(localized: "Open app"), systemImage: "arrow.up.left.and.arrow.down.right") { showing = true }
            }
        }
        .padding(12)
        .frame(maxWidth: 560, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(uiColor: .secondarySystemGroupedBackground)))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(.quaternary, lineWidth: 0.5))
        .sheet(isPresented: $showing) {
            AppPageSheet(title: app.title, messageId: message.id, actions: actions)
        }
    }

    private var blockedText: String? {
        switch app.blocked {
        case nil: nil
        case "too-large": String(localized: "This app is too large to store")
        default: String(localized: "This app's server did not send its page")
        }
    }
}

private struct AppPageSheet: View {
    let title: String
    let messageId: String
    let actions: TranscriptActions
    @Environment(\.dismiss) private var dismiss
    @State private var html: String?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Group {
                if let html {
                    AppFrame(html: html)
                } else if let error {
                    VStack(spacing: 12) {
                        Text(error).font(.system(size: 14)).foregroundStyle(.secondary).multilineTextAlignment(.center)
                        AskChipButton(title: String(localized: "Retry")) { Task { await load() } }
                    }
                    .padding()
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Done")) { dismiss() }
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        error = nil
        do {
            let doc = try await actions.appDocument(messageId: messageId)
            guard doc.srcdoc.hasPrefix("<!DOCTYPE html><meta http-equiv=\"Content-Security-Policy\"") else {
                error = String(localized: "The app's page didn't arrive complete.")
                return
            }
            html = doc.srcdoc
        } catch {
            self.error = failure(error)
        }
    }
}

/// Security: the page is a bot's own HTML. It runs with no bridge to the app,
/// in a non-persistent store, under the CSP meta the computer puts first;
/// it cannot navigate the frame or open windows, and a tapped http(s) link
/// opens in the browser instead.
private struct AppFrame: UIViewRepresentable {
    let html: String

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.loadHTMLString(html, baseURL: nil)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private var loaded = false

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            if action.targetFrame?.isMainFrame == false {
                decisionHandler(.allow)
                return
            }
            if !loaded, action.request.url?.absoluteString == "about:blank" {
                loaded = true
                decisionHandler(.allow)
                return
            }
            if action.navigationType == .linkActivated, let url = action.request.url,
               ["https", "http"].contains(url.scheme?.lowercased() ?? "") {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            nil
        }
    }
}

/// `HandoffStatusChip`: where work handed to another bot stands.
struct HandoffStatusChipView: View {
    let line: HandoffStatusData

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(tone).frame(width: 6, height: 6)
            Text(line.text).lineLimit(1)
        }
        .font(.system(size: 12))
        .foregroundStyle(line.state == "failed" ? Color.red : Color.secondary)
        .accessibilityElement(children: .combine)
    }

    private var tone: Color {
        switch line.state {
        case "claimed": .gray
        case "waiting": .orange
        case "done": .green
        case "failed": .red
        default: .accentColor
        }
    }
}
