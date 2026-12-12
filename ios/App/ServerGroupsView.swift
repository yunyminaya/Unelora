import CompanionCore
import SwiftUI

/// Settings → Server groups on the iPhone: the same as on the computer. Join your own servers' coordinators with a
/// one-use code, see each group, and open any server you are paired with to talk to its coordinator.
struct ServerGroupsView: View {
    @EnvironmentObject private var session: Session
    @State private var view: ServerGroups?
    @State private var error: String?
    @State private var busy = false
    @State private var groupName = ""
    @State private var serverName = ""
    @State private var code: String?
    @State private var joinCode = ""
    @State private var joinName = ""

    private var groups: [(String, [ServerGroupLink])] {
        Dictionary(grouping: view?.links ?? [], by: \.group).sorted { $0.key < $1.key }
    }

    var body: some View {
        Form {
            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
            if let view, !view.reachable {
                Section {
                    Text("Other servers can't reach this one encrypted yet. Give it an https address or a Tailscale name first. A server at home needs no open port: Tailscale connects out on its own.")
                        .font(.footnote)
                }
            }
            ForEach(groups, id: \.0) { group, links in
                Section(group) {
                    ForEach(links) { link in
                        HStack {
                            Text(link.name)
                            Spacer()
                            if let host = link.host, let paired = session.pairedComputer(host: host) {
                                Button("Talk") { session.switchComputer(to: paired.id) }
                                    .buttonStyle(.borderless)
                            }
                        }
                        .swipeActions {
                            Button("Leave", role: .destructive) { Task { await leave(link) } }
                        }
                    }
                }
            }
            Section {
                TextField("Group name", text: $groupName)
                TextField("This server's name", text: $serverName)
                Button("Open a group") { Task { await open() } }
                    .disabled(groupName.trimmed.isEmpty || serverName.trimmed.isEmpty || busy)
                if let code {
                    Text(code).font(.caption.monospaced()).textSelection(.enabled)
                    Button("Copy code") { UIPasteboard.general.string = code }
                }
            } header: {
                Text("Open a group")
            } footer: {
                Text("The code works once, for 15 minutes. Paste it on your other server.")
            }
            Section("Join a group") {
                TextField("Code", text: $joinCode).textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("This server's name", text: $joinName)
                Button("Join") { Task { await join() } }
                    .disabled(joinCode.trimmed.isEmpty || joinName.trimmed.isEmpty || busy)
            }
            if let view {
                Section {
                    Toggle("Only encrypted connections", isOn: Binding(get: { view.encryptedOnly }, set: { on in Task { await setEncrypted(on) } }))
                } footer: {
                    Text("Refuses plain http to teammates on other servers. https, Tailscale and this computer still work.")
                }
            }
        }
        .disabled(busy)
        .navigationTitle("Server groups")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func run(_ work: () async throws -> Void) async {
        busy = true
        defer { busy = false }
        do { try await work(); error = nil } catch { self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription }
    }

    private func load() async { await run { view = try await session.onActiveComputer { try await $0.serverGroups() } } }

    private func open() async {
        await run {
            code = try await session.onActiveComputer { try await $0.openServerGroup(group: groupName.trimmed, name: serverName.trimmed) }.code
        }
    }

    private func join() async {
        await run {
            _ = try await session.onActiveComputer { try await $0.joinServerGroup(code: joinCode.trimmed, name: joinName.trimmed) }
            joinCode = ""
            view = try await session.onActiveComputer { try await $0.serverGroups() }
        }
    }

    private func leave(_ link: ServerGroupLink) async {
        await run {
            try await session.onActiveComputer { try await $0.leaveServerGroup(id: link.id) }
            view = try await session.onActiveComputer { try await $0.serverGroups() }
        }
    }

    private func setEncrypted(_ on: Bool) async {
        await run { view = try await session.onActiveComputer { try await $0.setServerGroupsEncryptedOnly(on) } }
    }
}

private extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
