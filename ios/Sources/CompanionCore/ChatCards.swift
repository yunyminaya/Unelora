import Foundation

/// Every field is read leniently: these cards gain fields on the computer's
/// schedule, and one field of an unexpected shape must not drop the message.
private extension KeyedDecodingContainer {
    func lenient<T: Decodable>(_ type: T.Type, _ key: Key) -> T? {
        (try? decodeIfPresent(type, forKey: key)) ?? nil
    }
}

private struct AnyCodingKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ string: String) { stringValue = string }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

/// A connector the bot asked for (`kind: "connector"`), as desktop's `ConnectorCard` reads it.
public struct ConnectorCardData: Codable, Hashable, Sendable {
    public var slug: String
    public var label: String
    public var description: String?
    public var status: String?
    public var resumeKey: String?
    public var resumed: Bool?
    public var stopped: Bool?
    public var error: String?

    public var connected: Bool { status == "connected" }
    public var authorizing: Bool { status == "authorizing" }

    public init(slug: String, label: String, description: String? = nil, status: String? = nil,
                resumeKey: String? = nil, resumed: Bool? = nil, stopped: Bool? = nil, error: String? = nil) {
        self.slug = slug; self.label = label; self.description = description; self.status = status
        self.resumeKey = resumeKey; self.resumed = resumed; self.stopped = stopped; self.error = error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        slug = c.lenient(String.self, AnyCodingKey("slug")) ?? ""
        label = c.lenient(String.self, AnyCodingKey("label")) ?? slug
        description = c.lenient(String.self, AnyCodingKey("description"))
        status = c.lenient(String.self, AnyCodingKey("status"))
        resumeKey = c.lenient(String.self, AnyCodingKey("resumeKey"))
        resumed = c.lenient(Bool.self, AnyCodingKey("resumed"))
        stopped = c.lenient(Bool.self, AnyCodingKey("stopped"))
        error = c.lenient(String.self, AnyCodingKey("error"))
    }
}

/// A sign-in the bot is waiting on (`kind: "signin"`, wire field `signIn`).
public struct SignInCardData: Codable, Hashable, Sendable {
    public enum Outcome: Sendable { case done, cancelled, expired }

    public var url: String?
    public var site: String
    public var place: String?
    public var instruction: String?
    public var done: Bool?
    public var cancelled: Bool?
    public var expired: Bool?
    public var resumed: Bool?
    public var stopped: Bool?
    public var superseded: Bool?
    public var answeredInChat: Bool?
    public var savedLogin: String?
    public var error: String?

    /// `signInOutcome` in packages/phone-protocol/src/sign-in-request.ts.
    public var outcome: Outcome? {
        if done == true { return .done }
        if cancelled == true { return .cancelled }
        if expired == true { return .expired }
        return nil
    }

    public var waits: Bool {
        stopped != true && outcome == nil && superseded != true && answeredInChat != true
    }

    public init(site: String, url: String? = nil, place: String? = nil, instruction: String? = nil) {
        self.site = site; self.url = url; self.place = place; self.instruction = instruction
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        url = c.lenient(String.self, AnyCodingKey("url"))
        site = c.lenient(String.self, AnyCodingKey("site")) ?? ""
        place = c.lenient(String.self, AnyCodingKey("place"))
        instruction = c.lenient(String.self, AnyCodingKey("instruction"))
        done = c.lenient(Bool.self, AnyCodingKey("done"))
        cancelled = c.lenient(Bool.self, AnyCodingKey("cancelled"))
        expired = c.lenient(Bool.self, AnyCodingKey("expired"))
        resumed = c.lenient(Bool.self, AnyCodingKey("resumed"))
        stopped = c.lenient(Bool.self, AnyCodingKey("stopped"))
        superseded = c.lenient(Bool.self, AnyCodingKey("superseded"))
        answeredInChat = c.lenient(Bool.self, AnyCodingKey("answeredInChat"))
        savedLogin = c.lenient(String.self, AnyCodingKey("savedLogin"))
        error = c.lenient(String.self, AnyCodingKey("error"))
    }
}

/// The record a finished call leaves in the chat (`kind: "call"`).
public struct CallRecordData: Codable, Hashable, Sendable {
    public var callId: String?
    public var title: String?
    public var seconds: Double?
    public var endReason: String?

    /// "4:33", as desktop's `CallRecordRow` writes the length.
    public var duration: String {
        let total = max(0, Int(seconds ?? 0))
        let hours = total / 3600, minutes = (total % 3600) / 60, secs = total % 60
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, secs)
            : String(format: "%d:%02d", minutes, secs)
    }

    public init(title: String? = nil, seconds: Double? = nil) {
        self.title = title; self.seconds = seconds
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        callId = c.lenient(String.self, AnyCodingKey("callId"))
        title = c.lenient(String.self, AnyCodingKey("title"))
        seconds = c.lenient(Double.self, AnyCodingKey("seconds"))
        endReason = c.lenient(String.self, AnyCodingKey("endReason"))
    }
}

/// Who stopped a turn ("Unelora on Mac"), shown beside "Stopped".
public struct StoppedByData: Codable, Hashable, Sendable {
    public var name: String?
    public init(name: String?) { self.name = name }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        name = c.lenient(String.self, AnyCodingKey("name"))
    }
}

/// The bot that asked for this step on another bot's behalf.
public struct AskedByData: Codable, Hashable, Sendable {
    public var botId: String?
    public var name: String?
    public init(botId: String?, name: String?) { self.botId = botId; self.name = name }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        botId = c.lenient(String.self, AnyCodingKey("botId"))
        name = c.lenient(String.self, AnyCodingKey("name"))
    }
}

/// `stoppedWords` in src/components/CancelledTurnRow.tsx: the tool name of a
/// stopped turn starts with "stopped:"; a person's Stop says who stopped it.
public func stoppedTurnWords(toolName: String, stoppedBy: StoppedByData?) -> String? {
    guard toolName.hasPrefix("stopped:") else { return nil }
    guard toolName == "stopped: You stopped this." else { return String(localized: "Stopped", bundle: .main) }
    if let name = stoppedBy?.name?.trimmingCharacters(in: .whitespaces), !name.isEmpty {
        return String(localized: "\(name) stopped this.", bundle: .main)
    }
    return String(localized: "You stopped this.", bundle: .main)
}

/// A goal-driven run's receipt (`kind: "goal.run"`, wire field `goalRun`).
public struct GoalRunCardData: Codable, Hashable, Sendable {
    public var runId: String
    public var goal: String
    public var status: String
    public var coordinatorName: String
    public var turnCount: Int
    public var maxTurns: Int
    public var detail: String?

    public init(runId: String = "", goal: String, status: String, coordinatorName: String, turnCount: Int, maxTurns: Int, detail: String? = nil) {
        self.runId = runId; self.goal = goal; self.status = status; self.coordinatorName = coordinatorName
        self.turnCount = turnCount; self.maxTurns = maxTurns; self.detail = detail
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        runId = c.lenient(String.self, AnyCodingKey("runId")) ?? ""
        goal = c.lenient(String.self, AnyCodingKey("goal")) ?? ""
        status = c.lenient(String.self, AnyCodingKey("status")) ?? "working"
        coordinatorName = c.lenient(String.self, AnyCodingKey("coordinatorName")) ?? ""
        turnCount = c.lenient(Int.self, AnyCodingKey("turnCount")) ?? 0
        maxTurns = c.lenient(Int.self, AnyCodingKey("maxTurns")) ?? 0
        detail = c.lenient(String.self, AnyCodingKey("detail"))
    }
}

/// One task split into many parallel threads (`kind: "burst"`, wire field `burst`).
public struct BurstCardData: Codable, Hashable, Sendable {
    public struct Counts: Codable, Hashable, Sendable {
        public var queued = 0, running = 0, done = 0, failed = 0, cancelled = 0
        public init() {}
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: AnyCodingKey.self)
            queued = c.lenient(Int.self, AnyCodingKey("queued")) ?? 0
            running = c.lenient(Int.self, AnyCodingKey("running")) ?? 0
            done = c.lenient(Int.self, AnyCodingKey("done")) ?? 0
            failed = c.lenient(Int.self, AnyCodingKey("failed")) ?? 0
            cancelled = c.lenient(Int.self, AnyCodingKey("cancelled")) ?? 0
        }
    }

    public struct Failure: Codable, Hashable, Sendable {
        public var title: String
        public var reason: String?
    }

    public var burstId: String
    public var task: String
    public var phase: String
    public var total: Int
    public var requested: Int
    public var parallel: Int
    public var taskLimit: Int?
    public var modelName: String
    public var estimateMinutes: Int
    public var counts: Counts
    public var sample: [String]
    public var failed: [Failure]
    public var failedMore: Int?

    public init(burstId: String, task: String, phase: String, total: Int, parallel: Int, modelName: String,
                estimateMinutes: Int, counts: Counts = Counts(), sample: [String] = []) {
        self.burstId = burstId; self.task = task; self.phase = phase; self.total = total; self.requested = total
        self.parallel = parallel; self.modelName = modelName; self.estimateMinutes = estimateMinutes
        self.counts = counts; self.sample = sample; self.failed = []
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        burstId = c.lenient(String.self, AnyCodingKey("burstId")) ?? ""
        task = c.lenient(String.self, AnyCodingKey("task")) ?? ""
        phase = c.lenient(String.self, AnyCodingKey("phase")) ?? "preview"
        total = c.lenient(Int.self, AnyCodingKey("total")) ?? 0
        requested = c.lenient(Int.self, AnyCodingKey("requested")) ?? total
        parallel = c.lenient(Int.self, AnyCodingKey("parallel")) ?? 1
        taskLimit = c.lenient(Int.self, AnyCodingKey("taskLimit"))
        modelName = c.lenient(String.self, AnyCodingKey("modelName")) ?? ""
        estimateMinutes = c.lenient(Int.self, AnyCodingKey("estimateMinutes")) ?? 0
        counts = c.lenient(Counts.self, AnyCodingKey("counts")) ?? Counts()
        sample = c.lenient([String].self, AnyCodingKey("sample")) ?? []
        failed = c.lenient([Failure].self, AnyCodingKey("failed")) ?? []
        failedMore = c.lenient(Int.self, AnyCodingKey("failedMore"))
    }
}

/// One part of a burst, as `GET /api/bursts/<id>` lists it.
public struct BurstChildRow: Decodable, Hashable, Sendable, Identifiable {
    public var seq: Int
    public var title: String
    public var status: String
    public var threadId: String?
    public var error: String?
    public var id: Int { seq }
}

public struct BurstView: Decodable, Hashable, Sendable {
    public var children: [BurstChildRow]
}

/// A page a bot made (`kind: "app"`, wire field `app`). The HTML is fetched when the page opens.
public struct AppCardData: Codable, Hashable, Sendable {
    public var title: String
    public var rev: Int
    public var height: Double?
    public var blocked: String?
    public var hasDocument: Bool

    public init(title: String, rev: Int = 0, hasDocument: Bool = true) {
        self.title = title; self.rev = rev; self.hasDocument = hasDocument
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        title = c.lenient(String.self, AnyCodingKey("title")) ?? ""
        rev = c.lenient(Int.self, AnyCodingKey("rev")) ?? 0
        height = c.lenient(Double.self, AnyCodingKey("height"))
        blocked = c.lenient(String.self, AnyCodingKey("blocked"))
        hasDocument = !(c.lenient(String.self, AnyCodingKey("doc")) ?? "").isEmpty
    }
}

/// `AppDocument`: the stored page, CSP meta first.
public struct AppDocumentData: Decodable, Sendable {
    public var srcdoc: String
    public var csp: String?
}

/// Where work handed to another bot stands (`HandoffStatusLine`).
public struct HandoffStatusData: Codable, Hashable, Sendable {
    public var state: String
    public var waitingOnKind: String?
    public var waitingOnName: String?
    public var why: String?
    public var forPerson: String?
    public var forPrivate: Bool

    public init(state: String, waitingOnKind: String? = nil, waitingOnName: String? = nil, why: String? = nil) {
        self.state = state; self.waitingOnKind = waitingOnKind; self.waitingOnName = waitingOnName; self.why = why; self.forPrivate = false
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        state = c.lenient(String.self, AnyCodingKey("state")) ?? "working"
        let waiting = try? c.nestedContainer(keyedBy: AnyCodingKey.self, forKey: AnyCodingKey("waitingOn"))
        waitingOnKind = waiting?.lenient(String.self, AnyCodingKey("kind"))
        waitingOnName = waiting?.lenient(String.self, AnyCodingKey("name"))
        why = c.lenient(String.self, AnyCodingKey("why"))
        let person = try? c.nestedContainer(keyedBy: AnyCodingKey.self, forKey: AnyCodingKey("forPerson"))
        forPerson = person?.lenient(String.self, AnyCodingKey("name"))
        forPrivate = person?.lenient(Bool.self, AnyCodingKey("private")) ?? false
    }

    /// `handoffStatusText` in src/components/HandoffStatusChip.tsx.
    public var text: String {
        let stateText: String
        switch state {
        case "claimed": stateText = String(localized: "Claimed", bundle: .main)
        case "waiting":
            if let waitingOnName, !waitingOnName.isEmpty { stateText = String(localized: "Waiting on \(waitingOnName)", bundle: .main) }
            else if waitingOnKind == "bot" { stateText = String(localized: "Waiting on a teammate", bundle: .main) }
            else { stateText = String(localized: "Waiting on you", bundle: .main) }
        case "done": stateText = String(localized: "Done", bundle: .main)
        case "failed": stateText = why.map { String(localized: "Failed: \($0)", bundle: .main) } ?? String(localized: "Failed", bundle: .main)
        default: stateText = String(localized: "Working", bundle: .main)
        }
        guard let forPerson, !forPerson.isEmpty else { return stateText }
        return forPrivate ? String(localized: "\(stateText) · for \(forPerson) (private)", bundle: .main)
            : String(localized: "\(stateText) · for \(forPerson)", bundle: .main)
    }
}
