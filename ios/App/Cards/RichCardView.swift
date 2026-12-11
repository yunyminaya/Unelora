import SwiftUI
import CompanionCore

/// The cards a text line can carry, drawn under its bubble the way the computer draws them: an email draft, a block of
/// text to reuse, a check-back, a new bot's setup answers. A card the phone cannot draw yet gets one line and a button
/// that opens the computer's web app, so nothing a computer shows is missing here.
struct RichCardView: View {
    let message: Message
    let tint: Color
    let actions: TranscriptActions
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let draft = message.emailDraft { emailDraft(draft) }
            if let block = message.draftBlock { draftBlock(block) }
            if let check = message.checkBack { checkBack(check) }
            if message.setupOffer == true, let choices = message.setupChoices, !choices.isEmpty { setupChoices(choices) }
            if message.hasWebOnlyCard { webFallback }
        }
    }

    private func emailDraft(_ draft: EmailDraftCard) -> some View {
        card {
            Label(draft.sentAt == nil ? "Email draft" : "Email sent", systemImage: draft.sentAt == nil ? "envelope" : "paperplane")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(tint)
            field("To", draft.to)
            if let cc = draft.cc, !cc.isEmpty { field("Cc", cc) }
            if let bcc = draft.bcc, !bcc.isEmpty { field("Bcc", bcc) }
            Text(draft.subject).font(.subheadline.weight(.semibold))
            Text(draft.html == true ? plain(draft.body) : draft.body)
                .font(.subheadline)
                .textSelection(.enabled)
            if draft.sentAt == nil, let link = draft.url.flatMap(URL.init(string:)), link.scheme == "https" {
                Button("Open in Gmail") { openURL(link) }
                    .buttonStyle(.bordered)
            }
        }
    }

    private func draftBlock(_ block: DraftBlockCard) -> some View {
        card {
            if let title = block.title, !title.isEmpty {
                Text(title).font(.footnote.weight(.semibold)).foregroundStyle(tint)
            }
            Text(block.text).font(.subheadline).textSelection(.enabled)
            Button("Copy") {
                UIPasteboard.general.string = block.text
                Haptics.selection()
            }
            .buttonStyle(.bordered)
        }
    }

    private func checkBack(_ check: CheckBackCard) -> some View {
        card {
            Label {
                Text(check.status == "pending" ? "Checking back \(check.dueDate.formatted(date: .abbreviated, time: .shortened))" : "Checked back")
            } icon: {
                Image(systemName: "clock.arrow.circlepath")
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(tint)
            Text(check.note).font(.subheadline)
        }
    }

    private func setupChoices(_ choices: [String]) -> some View {
        card {
            ForEach(choices, id: \.self) { choice in
                Button {
                    Haptics.selection()
                    Task { await actions.sendWords(choice) }
                } label: {
                    Text(choice).frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
            }
        }
    }

    /// One line and the web: for a card type this build does not draw yet.
    @ViewBuilder
    private var webFallback: some View {
        if let web = actions.webURL {
            card {
                Text("This card opens on your computer's web app.").font(.footnote).foregroundStyle(.secondary)
                Button("Open on the web") { openURL(web) }
                    .buttonStyle(.bordered)
            }
        }
    }

    private func field(_ label: String, _ values: [String]) -> some View {
        Text("\(label): \(values.joined(separator: ", "))").font(.footnote).foregroundStyle(.secondary)
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6, content: content)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 14).strokeBorder(.quaternary))
    }

    /// An HTML body read as text: tags dropped, the common entities written out.
    private func plain(_ html: String) -> String {
        html.replacingOccurrences(of: "<br\\s*/?>", with: "\n", options: .regularExpression)
            .replacingOccurrences(of: "</p>", with: "\n\n")
            .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
            .replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
    }
}
