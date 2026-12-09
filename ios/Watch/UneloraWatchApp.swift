import AVFoundation
import NaturalLanguage
import SwiftUI

@main
struct UneloraWatchApp: App {
    @StateObject private var link = WatchLink()

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                #if DEBUG
                if ProcessInfo.processInfo.arguments.contains("-watch-chat") { AgentChatView(agentId: "a") } else { HomeView() }
                #else
                HomeView()
                #endif
            }
            .environmentObject(link)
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
            if !link.snapshot.agents.isEmpty {
                Section {
                    ForEach(link.snapshot.agents) { agent in
                        NavigationLink { TalkView(agent: agent) } label: {
                            Label { Text("Free call with \(agent.name)") } icon: { Image(systemName: "phone.fill").foregroundStyle(.green) }
                        }
                    }
                }
            }
            ForEach(link.snapshot.agents) { agent in
                NavigationLink { AgentChatView(agentId: agent.id) } label: {
                    HStack {
                        AgentFace(color: agent.color)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(agent.name)
                            if let last = agent.lines.last {
                                Text(last.text).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                        Spacer()
                        if agent.working { ProgressView().frame(width: 18).accessibilityLabel(Text("Working")) }
                    }
                }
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

/// One agent's chat on the watch: the same lines the phone shows, newest at
/// the bottom, with a reply field and the free call under them.
struct AgentChatView: View {
    let agentId: String
    @EnvironmentObject private var link: WatchLink
    @State private var notice: LocalizedStringKey?

    private var agent: WatchSnapshot.Agent? { link.snapshot.agents.first { $0.id == agentId } }

    var body: some View {
        if let agent {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 6) {
                        ForEach(agent.lines) { line in
                            ChatLineView(line: line).id(line.id)
                        }
                        if agent.working {
                            HStack { ProgressView().frame(width: 18); Spacer() }.id("working")
                        }
                        TextFieldLink(prompt: Text("Message for \(agent.name)")) {
                            Label("Reply", systemImage: "arrowshape.turn.up.left.fill").frame(maxWidth: .infinity)
                        } onSubmit: { text in
                            Task { notice = words(for: await link.run(.send(text: text, agentId: agent.id))) }
                        }
                        .tint(.blue)
                        .id("reply")
                        NavigationLink { TalkView(agent: agent) } label: {
                            Label { Text("Free call with \(agent.name)") } icon: { Image(systemName: "phone.fill").foregroundStyle(.green) }
                        }
                        if let notice { Text(notice).font(.caption2).foregroundStyle(.secondary) }
                    }
                }
                .onAppear { proxy.scrollTo("reply", anchor: .bottom) }
                .onChange(of: agent.lines.last?.id) { _, _ in withAnimation { proxy.scrollTo("reply", anchor: .bottom) } }
            }
            .disabled(link.busy)
            .navigationTitle(Text(verbatim: agent.name))
        } else {
            Text("That is no longer waiting.")
        }
    }
}

private struct ChatLineView: View {
    let line: WatchSnapshot.Line

    var body: some View {
        HStack(alignment: .bottom) {
            if line.mine { Spacer(minLength: 16) }
            HStack(alignment: .top, spacing: 4) {
                if let icon = line.icon { Image(systemName: icon).font(.caption2) }
                Text(line.text).font(.footnote)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .foregroundStyle(line.mine ? Color.white : Color.primary)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(line.mine ? Color.blue : Color.gray.opacity(0.3)))
            if !line.mine { Spacer(minLength: 16) }
        }
        .accessibilityElement(children: .combine)
    }
}

func words(for result: WatchResult) -> LocalizedStringKey {
    switch result {
    case let .done(reached, of) where of > 1: return "Sent to \(reached) of \(of) agents"
    case .done: return "Sent"
    case .gone: return "That is no longer waiting."
    case .failed: return "Not sent. Check that your iPhone and computer are connected."
    case .reply, .audio: return "Sent"
    }
}

/// A free call on the watch: dictate (the watch's own, free), the iPhone
/// sends it and waits, and the watch reads the answer with its own voice.
struct TalkView: View {
    let agent: WatchSnapshot.Agent
    @EnvironmentObject private var link: WatchLink
    @StateObject private var voice = WatchVoice()
    @State private var heard = ""
    @State private var reply = ""
    @State private var notice: LocalizedStringKey?

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                AgentFace(color: agent.color)
                if link.busy {
                    ProgressView()
                    Text("\(agent.name) is thinking…").font(.caption)
                } else {
                    TextFieldLink(prompt: Text("Talk to \(agent.name)")) {
                        Label(reply.isEmpty ? "Talk" : "Talk again", systemImage: "mic.fill")
                            .frame(maxWidth: .infinity)
                    } onSubmit: { text in turn(text) }
                    .tint(.green)
                }
                if !heard.isEmpty { Text(heard).font(.caption2).foregroundStyle(.secondary) }
                if !reply.isEmpty {
                    Text(reply).font(.footnote)
                    Button { voice.speak(reply) } label: { Label("Repeat", systemImage: "speaker.wave.2.fill") }
                }
                if let notice { Text(notice).font(.caption).foregroundStyle(.secondary) }
            }
        }
        .navigationTitle(Text(verbatim: agent.name))
        .onAppear { voice.link = link }
        .onDisappear { voice.stop() }
    }

    private func turn(_ text: String) {
        let said = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !said.isEmpty else { return }
        heard = said
        notice = nil
        voice.stop()
        Task {
            switch await link.run(.talk(text: said, agentId: agent.id)) {
            case let .reply(text):
                reply = text
                voice.speak(text)
            case .done:
                notice = "\(agent.name) is still working. The answer will be in the chat."
            case let other:
                notice = words(for: other)
            }
        }
    }
}

/// Reads an answer sentence by sentence in the computer's natural voice, fetching the next while one plays;
/// a sentence that cannot come that way is read by the watch's own voice.
@MainActor
final class WatchVoice: NSObject, ObservableObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    weak var link: WatchLink?
    private let synthesizer = AVSpeechSynthesizer()
    private var player: AVAudioPlayer?
    private var generation = 0
    private var finished: CheckedContinuation<Void, Never>?

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func speak(_ text: String) {
        stop()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        let language = Self.language(of: text)
        let parts = Self.sentences(text)
        let current = generation
        Task { await play(parts, language: language, generation: current) }
    }

    private func play(_ parts: [String], language: String, generation current: Int) async {
        var next: Task<Data?, Never>? = parts.first.map { first in Task { await link?.naturalVoice(first, language: language) } }
        for (index, part) in parts.enumerated() {
            let audio = await next?.value
            guard current == generation else { return }
            next = index + 1 < parts.count ? Task { [parts] in await link?.naturalVoice(parts[index + 1], language: language) } : nil
            if let audio, let player = try? AVAudioPlayer(data: audio, fileTypeHint: AVFileType.m4a.rawValue) {
                self.player = player
                player.delegate = self
                await withCheckedContinuation { continuation in
                    finished = continuation
                    if !player.play() { finish() }
                }
            } else {
                await withCheckedContinuation { continuation in
                    finished = continuation
                    synthesizer.speak(Self.utterance(part, language: language))
                }
            }
            guard current == generation else { return }
        }
    }

    func stop() {
        generation += 1
        player?.stop()
        player = nil
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        finish()
    }

    private func finish() {
        finished?.resume()
        finished = nil
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.finish() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finish() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finish() }
    }

    private static func language(of text: String) -> String {
        let recognizer = NLLanguageRecognizer()
        recognizer.languageConstraints = [.spanish, .english]
        recognizer.processString(text)
        if let found = recognizer.dominantLanguage { return found == .spanish ? "es" : "en" }
        return Locale.preferredLanguages.first?.hasPrefix("es") == true ? "es" : "en"
    }

    /// Short pieces: one watch reply holds about 64 KB, some ten seconds of good-quality speech.
    private static func sentences(_ text: String, limit: Int = 140) -> [String] {
        var pieces: [String] = []
        text.enumerateSubstrings(in: text.startIndex..., options: .bySentences) { sentence, _, _, _ in
            guard var rest = sentence?.trimmingCharacters(in: .whitespacesAndNewlines), !rest.isEmpty else { return }
            while rest.count > limit {
                let window = rest.prefix(limit)
                let cut = window.lastIndex(where: { $0 == "," || $0 == ";" || $0 == " " }) ?? window.endIndex
                pieces.append(String(rest[..<cut]).trimmingCharacters(in: .whitespaces))
                rest = String(rest[cut...]).trimmingCharacters(in: CharacterSet(charactersIn: ",; "))
            }
            if !rest.isEmpty { pieces.append(rest) }
        }
        return pieces.isEmpty ? [text] : pieces
    }

    private static func utterance(_ text: String, language: String) -> AVSpeechUtterance {
        let utterance = AVSpeechUtterance(string: text)
        let voices = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix(language) }
        utterance.voice = voices.max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: language)
        return utterance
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
