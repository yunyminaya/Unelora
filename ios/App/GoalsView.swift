import CompanionCore
import SwiftUI

struct GoalsView: View {
    @EnvironmentObject private var session: Session
    let bot: Bot
    @State private var goals: [LongGoal] = []
    @State private var loading = true
    @State private var failed = false
    @State private var working: String?
    @State private var removing: LongGoal?

    private var current: [LongGoal] { goals.filter { !$0.isEnded } }
    private var ended: [LongGoal] { goals.filter(\.isEnded) }

    var body: some View {
        List {
            if failed {
                Section {
                    Text("Couldn't load the goals. Try again.").foregroundStyle(.secondary)
                    Button("Try again") { Task { await reload() } }
                }
            } else if goals.isEmpty && !loading {
                EmptyStateView("Goals", systemImage: "target", description: Text("Tell \(bot.name) what you want to reach. It works on it between chats and asks when it needs you."))
            }
            if !current.isEmpty { Section { rows(current) } }
            if !ended.isEmpty { Section("Finished") { rows(ended) } }
        }
        .navigationTitle("Goals")
        .navigationBarTitleDisplayMode(.inline)
        .overlay { if loading && goals.isEmpty { ProgressView() } }
        .task { await reload() }
        .refreshable { await reload() }
        .confirmationDialog(
            "Remove \(removing?.title ?? "")",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) {
                guard let goal = removing else { return }
                removing = nil
                Task { await change(goal) { await session.deleteGoal(goal) } }
            }
        }
    }

    private func rows(_ list: [LongGoal]) -> some View {
        ForEach(list) { goal in
            GoalRow(
                goal: goal,
                busy: working != nil,
                setStatus: { status in Task { await change(goal) { await session.setGoalStatus(goal, status: status) } } },
                answer: { option in Task { await change(goal) { await session.answerGoal(goal, with: option) } } }
            )
            .swipeActions(edge: .trailing) {
                Button("Delete", role: .destructive) { removing = goal }
            }
        }
    }

    private func reload() async {
        loading = true
        defer { loading = false }
        guard let loaded = await session.loadGoals(botId: bot.id) else {
            failed = !Task.isCancelled && goals.isEmpty
            return
        }
        failed = false
        goals = LongGoal.inOrder(loaded)
    }

    private func change(_ goal: LongGoal, _ action: () async -> Bool) async {
        guard working == nil else { return }
        working = goal.id
        defer { working = nil }
        if await action() { await reload() }
    }
}

private struct GoalRow: View {
    let goal: LongGoal
    let busy: Bool
    let setStatus: (String) -> Void
    let answer: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(goal.title).font(.headline)
            Text(goal.outcome).font(.subheadline).foregroundStyle(.secondary)
            status
            ProgressView(value: min(max(goal.progress, 0), 100), total: 100)
                .accessibilityLabel(Text("Progress of \(goal.title)"))
            if let next = goal.nextStep, !goal.isEnded {
                Text("Next: \(next)").font(.footnote).foregroundStyle(.secondary)
            }
            site
            plan
            question
            if !goal.isEnded { control }
        }
        .padding(.leading, goal.parentId == nil ? 0 : 16)
        .padding(.vertical, 4)
    }

    private var status: some View {
        HStack {
            statusText
            Spacer()
            Text(verbatim: "\(Int(goal.progress)) %")
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
    }

    private var statusText: Text {
        switch goal.status {
        case "proposed": return Text("Proposed: waits for you")
        case "active": return Text("Working on it")
        case "asking": return Text("Needs your answer")
        case "stalled": return Text("Stopped: no progress")
        case "paused": return Text("Paused")
        case "done": return Text("Done")
        case "dropped": return Text("Dropped")
        default: return Text(verbatim: goal.status)
        }
    }

    @ViewBuilder private var site: some View {
        if let watch = goal.watch {
            if watch.down != nil {
                Label("\(watch.url) is not answering", systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange)
            } else {
                Label("Watching \(watch.url)", systemImage: "eye").font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder private var plan: some View {
        if let steps = goal.plan, !steps.isEmpty {
            DisclosureGroup {
                ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                    Label(step.text, systemImage: step.done ? "checkmark.circle.fill" : "circle").font(.footnote)
                }
            } label: {
                Text("Plan").font(.footnote)
            }
        }
    }

    @ViewBuilder private var question: some View {
        if let question = goal.question, !goal.isEnded {
            Text(question.text).font(.subheadline)
            ForEach(Array(question.options.enumerated()), id: \.offset) { _, option in
                Button(option) { answer(option) }
                    .buttonStyle(.bordered)
                    .disabled(busy)
            }
        }
    }

    private var control: some View {
        Button { setStatus(goal.isRunning ? "paused" : "active") } label: {
            if goal.isRunning { Text("Pause") } else if goal.status == "proposed" { Text("Start") } else { Text("Resume") }
        }
        .buttonStyle(.bordered)
        .disabled(busy)
    }
}
