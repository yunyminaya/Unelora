// Desktop's ask cards (src/components/AskCard.tsx and the cards built on it),
// drawn the same way on the phone: an open card while the bot waits on the
// person, one quiet settled line once it does not.
import SwiftUI
import CompanionCore

enum AskSettledTone { case done, closed, stopped, expired, waiting }

/// `AskSettledLine`: 13pt tertiary text after a 16pt status mark.
struct AskSettledLine<Action: View>: View {
    var tone: AskSettledTone = .done
    let lead: String
    let rest: String
    var detail: String? = nil
    @ViewBuilder var action: () -> Action

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                mark.frame(width: 16, height: 16)
                (Text(lead).foregroundColor(.secondary) + Text(rest.isEmpty ? "" : " · \(rest)"))
                    .lineLimit(1)
                    .truncationMode(.tail)
                action()
            }
            .font(.system(size: 13))
            .foregroundStyle(.tertiary)
            if let detail, !detail.isEmpty {
                Text(detail)
                    .font(.system(size: 12))
                    .foregroundStyle(.red)
                    .padding(.leading, 22)
            }
        }
        .frame(maxWidth: 560, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var mark: some View {
        switch tone {
        case .done: Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(.green)
        case .closed: Image(systemName: "xmark").font(.system(size: 11, weight: .semibold))
        case .stopped: Image(systemName: "stop.fill").font(.system(size: 9))
        case .expired: Image(systemName: "clock").font(.system(size: 12))
        case .waiting: ProgressView().controlSize(.mini)
        }
    }
}

extension AskSettledLine where Action == EmptyView {
    init(tone: AskSettledTone = .done, lead: String, rest: String, detail: String? = nil) {
        self.init(tone: tone, lead: lead, rest: rest, detail: detail) { EmptyView() }
    }
}

/// `AskCard`: an 18pt-rounded raised card with an icon, a title, an
/// explanation and a row of actions.
struct AskCardShell<Content: View, Footer: View>: View {
    let icon: String
    let title: String
    var explanation: String? = nil
    @ViewBuilder var content: () -> Content
    @ViewBuilder var footer: () -> Footer

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: 14))
                    .foregroundStyle(.secondary)
                    .padding(.top, 3)
                Text(title)
                    .font(.system(size: 15, weight: .medium))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let explanation, !explanation.isEmpty {
                Text(explanation)
                    .font(.system(size: 14))
                    .foregroundStyle(.secondary)
                    .padding(.top, 4)
                    .fixedSize(horizontal: false, vertical: true)
            }
            content()
            HStack(spacing: 8) { footer() }
                .padding(.top, 12)
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 14)
        .frame(maxWidth: 560, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Color(uiColor: .secondarySystemGroupedBackground))
                .shadow(color: .black.opacity(0.08), radius: 10, y: 3)
        )
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(.quaternary, lineWidth: 0.5))
    }
}

/// Desktop's `ASK_CHIP` buttons: a quiet one and the primary one.
struct AskChipButton: View {
    let title: String
    var systemImage: String? = nil
    var primary = false
    var busy = false
    let action: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            HStack(spacing: 5) {
                if busy { ProgressView().controlSize(.mini) } else if let systemImage { Image(systemName: systemImage).font(.system(size: 12, weight: .semibold)) }
                Text(title).font(.system(size: 14, weight: .medium))
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .foregroundStyle(primary ? Color.white : Color.primary)
            .background(Capsule().fill(primary ? Color.accentColor : Color.secondary.opacity(0.12)))
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }
}

private func failure(_ error: Error) -> String {
    (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
}

/// `ConnectorCard`: the bot asked for an app to be connected.
struct ConnectorCardView: View {
    let message: Message
    let connector: ConnectorCardData
    let context: TranscriptRowContext
    let actions: TranscriptActions
    @Environment(\.openURL) private var openURL
    @State private var busy = false
    @State private var error: String?
    @State private var dismissed = false

    private var botId: String? { message.from?.botId ?? context.botId }

    var body: some View {
        let shownError = error ?? connector.error
        if connector.stopped == true && !connector.connected {
            AskSettledLine(tone: .closed, lead: connector.label, rest: String(localized: "Stopped"))
        } else if connector.connected {
            AskSettledLine(
                tone: .done, lead: connector.label,
                rest: [String(localized: "Connected"),
                       connector.resumed == true ? String(localized: "Continuing") : (connector.stopped == true ? String(localized: "Stopped") : nil)]
                    .compactMap { $0 }.joined(separator: " · "),
                detail: shownError
            ) {
                if connector.resumed != true && connector.stopped != true, let botId {
                    Button {
                        run { try await actions.resumeConnector(botId: botId, messageId: message.id) }
                    } label: {
                        Label(String(localized: "Continue task"), systemImage: "arrow.clockwise")
                            .font(.system(size: 13, weight: .medium))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.accentColor)
                    .disabled(busy)
                }
            }
        } else if !dismissed {
            AskCardShell(icon: "powerplug", title: connector.label, explanation: connector.description) {
                Text(String(localized: "Sign in or enter the app key on the secure connection page, never in chat."))
                    .font(.system(size: 12))
                    .foregroundStyle(.tertiary)
                    .padding(.top, 8)
                if let shownError, !shownError.isEmpty {
                    Text(shownError).font(.system(size: 12)).foregroundStyle(.red).padding(.top, 6)
                }
            } footer: {
                HStack(spacing: 6) {
                    if connector.authorizing { ProgressView().controlSize(.mini) }
                    Text(connector.authorizing ? String(localized: "Waiting for sign-in…") : String(localized: "Requested by your bot"))
                }
                .font(.system(size: 12))
                .foregroundStyle(.tertiary)
                Spacer(minLength: 4)
                if let botId {
                    AskChipButton(title: String(localized: "Not now")) {
                        dismissed = true
                        Task { try? await actions.dismissConnector(botId: botId, messageId: message.id) }
                    }
                    AskChipButton(title: String(localized: "Open authorization page"), systemImage: "arrow.up.right", primary: true, busy: busy) {
                        run {
                            if let url = try await actions.authorizeConnector(botId: botId, messageId: message.id) { openURL(url) }
                        }
                    }
                }
            }
        }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        busy = true
        error = nil
        Task { @MainActor in
            defer { busy = false }
            do { try await work() } catch { self.error = failure(error) }
        }
    }
}

/// `SignInRequestCard`: the bot needs the person signed in to a site.
struct SignInCardView: View {
    let message: Message
    let card: SignInCardData
    let context: TranscriptRowContext
    let actions: TranscriptActions
    @Environment(\.openURL) private var openURL
    @State private var pending: Bool?
    @State private var error: String?

    private var botId: String? { message.from?.botId ?? context.botId }

    var body: some View {
        let shownError = error ?? card.error
        if card.answeredInChat == true {
            AskSettledLine(tone: .done, lead: card.site, rest: String(localized: "You answered in the chat"))
        } else if card.superseded == true || (card.stopped == true && card.outcome == nil) {
            AskSettledLine(tone: .closed, lead: card.site,
                           rest: card.superseded == true ? String(localized: "Superseded by a newer request") : String(localized: "Stopped"))
        } else if let outcome = card.outcome {
            let lead = card.savedLogin.map { String(localized: "Login saved for \($0)") }
                ?? (outcome == .done ? String(localized: "Signed in to \(card.site)") : String(localized: "Sign-in to \(card.site) declined"))
            let rest = card.resumed == true ? String(localized: "\(context.name) is continuing")
                : card.stopped == true ? String(localized: "Stopped")
                : shownError != nil ? String(localized: "Resuming failed") : String(localized: "Waiting to resume")
            AskSettledLine(
                tone: outcome == .cancelled ? .closed : (card.resumed == true || card.stopped == true || shownError != nil ? .done : .waiting),
                lead: lead, rest: rest, detail: shownError
            )
        } else {
            AskCardShell(icon: "person.badge.key", title: String(localized: "Sign in needed"),
                         explanation: card.instruction ?? String(localized: "\(context.name) needs you to sign in to \(card.site)")) {
                if let shownError, !shownError.isEmpty {
                    Text(shownError).font(.system(size: 12)).foregroundStyle(.red).padding(.top, 6)
                }
            } footer: {
                if let botId {
                    AskChipButton(title: String(localized: "Cancel"), systemImage: "xmark", busy: pending == false) { answer(botId, done: false) }
                    if let url = card.url.flatMap(URL.init(string:)), card.place != "local" {
                        AskChipButton(title: String(localized: "Open"), systemImage: "arrow.up.right") { openURL(url) }
                    }
                    Spacer(minLength: 4)
                    AskChipButton(title: String(localized: "Done"), systemImage: "checkmark", primary: true, busy: pending == true) { answer(botId, done: true) }
                }
            }
        }
    }

    private func answer(_ botId: String, done: Bool) {
        guard pending == nil else { return }
        pending = done
        error = nil
        Task { @MainActor in
            defer { pending = nil }
            do { try await actions.answerSignIn(botId: botId, messageId: message.id, done: done) } catch { self.error = failure(error) }
        }
    }
}

/// `CallRecordRow`: a centred capsule for a call that ended.
struct CallRecordView: View {
    let call: CallRecordData
    let botName: String

    var body: some View {
        let title = call.title?.trimmingCharacters(in: .whitespaces).nonEmpty ?? String(localized: "Call with \(botName)")
        HStack(spacing: 8) {
            Image(systemName: "waveform").font(.system(size: 13)).foregroundStyle(Color.accentColor)
            Text(title).font(.system(size: 13, weight: .medium)).lineLimit(1)
            Text("· \(call.duration)").font(.system(size: 13).monospacedDigit()).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(uiColor: .secondarySystemBackground)))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(.quaternary, lineWidth: 0.5))
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}
