import SwiftUI

@main
struct UneloraWatchApp: App {
    @StateObject private var link = WatchLink()

    var body: some Scene {
        WindowGroup {
            NavigationStack { HomeView() }.environmentObject(link)
        }
    }
}

private struct AgentFace: View {
    let color: String
    private static let pictured: Set = ["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral", "silver", "chrome"]

    var body: some View {
        Image("robot-face-\(Self.pictured.contains(color) ? color : "silver")")
            .resizable().scaledToFit().frame(width: 30, height: 30).accessibilityHidden(true)
    }
}

struct HomeView: View {
    @EnvironmentObject private var link: WatchLink
    @State private var notice: LocalizedStringKey?

    var body: some View {
        List {
            if !link.snapshot.paired {
                Text("Open Unelora on your iPhone and connect your computer.")
            }
            if let heard = link.heard {
                VStack(alignment: .leading) {
                    Text(heard.agent).font(.headline)
                    Text(heard.text).font(.caption)
                }
            }
            if (link.snapshot.computers ?? []).count > 1 {
                Section("Servers") {
                    ForEach(link.snapshot.computers ?? []) { computer in
                        Button { order(.useComputer(id: computer.id), quiet: true) } label: {
                            Label(computer.name, systemImage: computer.active ? "checkmark.circle.fill" : "server.rack")
                        }
                    }
                }
            }
            ForEach(link.snapshot.asks) { ask in
                NavigationLink { AskView(ask: ask) } label: {
                    HStack {
                        AgentFace(color: ask.color)
                        VStack(alignment: .leading) {
                            Text("\(ask.agent) needs you").font(.headline)
                            Text(ask.question).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                }
            }
            if link.snapshot.agents.count > 1 {
                TextFieldLink(prompt: Text("Order for all agents")) {
                    Label("Tell everyone", systemImage: "megaphone.fill")
                } onSubmit: { text in order(.sendAll(text: text)) }
            }
            ForEach(link.snapshot.agents) { agent in
                TextFieldLink(prompt: Text("Message for \(agent.name)")) {
                    HStack {
                        AgentFace(color: agent.color)
                        Text(agent.name)
                        Spacer()
                        if agent.working { ProgressView().frame(width: 18).accessibilityLabel(Text("Working")) }
                    }
                } onSubmit: { text in order(.send(text: text, agentId: agent.id)) }
            }
        }
        .disabled(link.busy)
        .navigationTitle(Text(verbatim: "Unelora"))
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
            Button("OK") { notice = nil }
        }
    }

    private func order(_ command: WatchCommand, quiet: Bool = false) {
        Task {
            let result = await link.run(command)
            if case .done = result, quiet { return }
            notice = words(for: result)
        }
    }
}

func words(for result: WatchResult) -> LocalizedStringKey {
    switch result {
    case let .done(reached, of) where of > 1: return "Sent to \(reached) of \(of) agents"
    case .done: return "Sent"
    case .gone: return "That is no longer waiting."
    case .failed: return "Not sent. Check that your iPhone and computer are connected."
    }
}

struct AskView: View {
    let ask: WatchSnapshot.Ask
    @EnvironmentObject private var link: WatchLink
    @Environment(\.dismiss) private var dismiss
    @State private var notice: LocalizedStringKey?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(ask.agent).font(.headline)
                Text(ask.question)
                ForEach(ask.options, id: \.self) { option in
                    Button { answer(option) } label: { OptionLabel.text(option).frame(maxWidth: .infinity) }
                }
                if let notice { Text(notice).font(.caption).foregroundStyle(.secondary) }
            }
        }
        .disabled(link.busy)
    }

    private func answer(_ option: String) {
        Task {
            let result = await link.run(.answer(requestId: ask.id, threadId: ask.threadId, choice: option))
            if case .done = result { dismiss() } else { notice = words(for: result) }
        }
    }
}
