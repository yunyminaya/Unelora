import Foundation

/// One goal a bot moves forward over days, as `GET /api/bots/:id/goals` returns it.
public struct LongGoal: Codable, Hashable, Identifiable, Sendable {
    public struct Question: Codable, Hashable, Sendable {
        public var text: String
        public var options: [String]
    }

    public struct Step: Codable, Hashable, Sendable {
        public var text: String
        public var done: Bool
    }

    public struct Watch: Codable, Hashable, Sendable {
        public var url: String
        public var down: Double?
    }

    public var id: String
    public var botId: String
    public var threadId: String
    public var title: String
    public var outcome: String
    public var parentId: String?
    public var status: String
    public var progress: Double
    public var nextStep: String?
    public var question: Question?
    public var watch: Watch?
    public var plan: [Step]?

    public var isEnded: Bool { status == "done" || status == "dropped" }
    public var isRunning: Bool { status == "active" || status == "asking" }

    /// Sub-goals follow their parent; a goal whose parent is not listed stands on its own.
    public static func inOrder(_ goals: [LongGoal]) -> [LongGoal] {
        let ids = Set(goals.map(\.id))
        var placed = Set<String>()
        var ordered: [LongGoal] = []
        func place(_ goal: LongGoal) {
            guard placed.insert(goal.id).inserted else { return }
            ordered.append(goal)
            goals.filter { $0.parentId == goal.id }.forEach(place)
        }
        goals.filter { goal in goal.parentId.map { !ids.contains($0) } ?? true }.forEach(place)
        goals.forEach(place)
        return ordered
    }
}

struct LongGoalsResponse: Codable, Sendable { var goals: [LongGoal] }
struct LongGoalResponse: Codable, Sendable { var goal: LongGoal }
