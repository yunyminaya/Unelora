import CompanionCore
import SwiftUI

/// The person's inbox and saved notifications from the paired computer.
struct PersonalFeedsView: View {
    enum Tab: Hashable { case inbox, notifications }

    let open: (String) -> Void
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var tab: Tab = .inbox
    @State private var inbox: [InboxLine]?
    @State private var notifications: [NotificationEntry]?
    @State private var failed = false
    @State private var busy = false

    private var needsYou: [InboxLine] { (inbox ?? []).filter(\.waitsOnPerson) }
    private var news: [InboxLine] { (inbox ?? []).filter { $0.tab == "info" } }
    private var done: [InboxLine] { (inbox ?? []).filter { $0.tab == "done" } }

    var body: some View {
        NavigationStack {
            List {
                Picker("Show", selection: $tab) {
                    Text("Inbox").tag(Tab.inbox)
                    Text("Notifications").tag(Tab.notifications)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("feeds-tab")

                switch tab {
                case .inbox: inboxSections
                case .notifications: notificationSections
                }

                if failed {
                    Section {
                        EmptyStateView(String(localized: "Couldn't load"), systemImage: "wifi.exclamationmark")
                    }
                }
            }
            .navigationTitle(tab == .inbox ? "Inbox" : "Notifications")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) { tabActions }
            }
            .overlay {
                if (tab == .inbox ? inbox == nil : notifications == nil) && !failed { ProgressView() }
            }
            .task(id: session.connection?.id) { await load() }
            .refreshable { await load() }
        }
    }

    @ViewBuilder
    private var inboxSections: some View {
        if let inbox, inbox.isEmpty {
            Section { Text("Nothing in your inbox.").foregroundStyle(.secondary) }
        }
        lineSection("Waiting for you", needsYou)
        lineSection("News", news)
        lineSection("Done", done)
    }

    @ViewBuilder
    private func lineSection(_ title: LocalizedStringKey, _ lines: [InboxLine]) -> some View {
        if !lines.isEmpty {
            Section(title) {
                ForEach(lines) { line in
                    Button { openLine(line) } label: { InboxLineRow(line: line) }
                        .buttonStyle(.plain)
                        .swipeActions(edge: .trailing) {
                            if line.tab == "info" {
                                Button { Task { await mark(line, .done) } } label: {
                                    Label("Done", systemImage: "checkmark")
                                }
                                .tint(.green)
                            }
                            Button { Task { await mark(line, line.unread ? .read : .unread) } } label: {
                                Label(line.unread ? "Mark read" : "Mark unread",
                                      systemImage: line.unread ? "envelope.open" : "envelope.badge")
                            }
                            .tint(.accentColor)
                        }
                        .disabled(busy)
                }
            }
        }
    }

    @ViewBuilder
    private var notificationSections: some View {
        if let notifications, notifications.isEmpty {
            Section { Text("No notifications.").foregroundStyle(.secondary) }
        }
        if let notifications, !notifications.isEmpty {
            Section {
                ForEach(notifications) { entry in
                    Button { openNotification(entry) } label: { NotificationRow(entry: entry) }
                        .buttonStyle(.plain)
                        .disabled(busy)
                }
            }
        }
    }

    @ViewBuilder
    private var tabActions: some View {
        Menu {
            Button {
                Task { await markAllRead() }
            } label: { Label("Mark all read", systemImage: "envelope.open") }
            if tab == .notifications {
                Button(role: .destructive) {
                    Task { await clearNotifications() }
                } label: { Label("Clear all", systemImage: "trash") }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .disabled(busy || (tab == .inbox ? inbox == nil : notifications == nil))
        .accessibilityLabel("More")
    }

    private func load() async {
        failed = false
        async let lines = session.personalFeed { try await $0.inbox().rows }
        async let entries = session.personalFeed { try await $0.notifications() }
        let (loadedLines, loadedEntries) = await (lines, entries)
        guard !Task.isCancelled else { return }
        if let loadedLines { inbox = loadedLines }
        if let loadedEntries { notifications = loadedEntries }
        failed = loadedLines == nil && loadedEntries == nil
    }

    private func change(_ body: @escaping (CompanionClient) async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        _ = await session.personalFeed(body)
    }

    private func mark(_ line: InboxLine, _ mark: InboxMark) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        if let rows = await session.personalFeed({ try await $0.markInbox(line: line.id, mark).rows }) {
            inbox = rows
        }
    }

    private func markAllRead() async {
        switch tab {
        case .inbox:
            guard !busy else { return }
            busy = true
            defer { busy = false }
            if let rows = await session.personalFeed({ try await $0.markInboxAllRead().rows }) { inbox = rows }
        case .notifications:
            await change { try await $0.markNotificationsAllRead() }
            notifications = notifications?.map { var entry = $0; entry.read = true; return entry }
        }
    }

    private func clearNotifications() async {
        await change { try await $0.clearNotifications() }
        if let fresh = await session.personalFeed({ try await $0.notifications() }) { notifications = fresh }
    }

    private func openLine(_ line: InboxLine) {
        if line.unread { Task { await mark(line, .read) } }
        guard let origin = line.origin else { return }
        dismiss()
        open(origin.threadId)
    }

    private func openNotification(_ entry: NotificationEntry) {
        if !entry.read {
            Task { await change { try await $0.markNotificationRead(id: entry.id) } }
            notifications = notifications?.map { $0.id == entry.id ? { var read = $0; read.read = true; return read }($0) : $0 }
        }
        guard !entry.threadId.isEmpty else { return }
        dismiss()
        open(entry.threadId)
    }
}

private struct InboxLineRow: View {
    let line: InboxLine

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(line.unread ? Color.accentColor : Color.clear)
                .frame(width: 8, height: 8)
                .padding(.top, 6)
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(line.from.name).font(.subheadline.weight(line.unread ? .semibold : .regular))
                    Spacer()
                    Text(line.date, style: .relative).font(.caption).foregroundStyle(.secondary)
                }
                if let title = line.origin?.title, !title.isEmpty {
                    Text(title).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Text(line.text).font(.subheadline).lineLimit(3)
            }
        }
        .contentShape(Rectangle())
    }
}

private struct NotificationRow: View {
    let entry: NotificationEntry

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(entry.read ? Color.clear : Color.accentColor)
                .frame(width: 8, height: 8)
                .padding(.top, 6)
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(entry.title.isEmpty ? entry.botName : entry.title)
                        .font(.subheadline.weight(entry.read ? .regular : .semibold))
                    Spacer()
                    Text(entry.date, style: .relative).font(.caption).foregroundStyle(.secondary)
                }
                Text(entry.body).font(.subheadline).lineLimit(3)
            }
        }
        .contentShape(Rectangle())
    }
}
