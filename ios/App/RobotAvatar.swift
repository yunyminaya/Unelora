import SwiftUI
#if canImport(UIKit)
import UIKit
#endif
import CompanionCore

enum RobotPalette {
    private static let hex: [String: String] = [
        "green": "#009957",
        "blue": "#377FE6",
        "red": "#D94B52",
        "orange": "#E78531",
        "purple": "#8057C8",
        "cyan": "#0EA5C6",
        "pink": "#D84F8B",
        "yellow": "#D8A729",
        "teal": "#01A492",
        "coral": "#E5634E",
    ]

    private static let pictured = Set(hex.keys).union(["silver", "chrome"])

    static func picture(_ name: String, size: CGFloat) -> String {
        "robot-\(size < 37 ? "face" : "full")-\(pictured.contains(name) ? name : "silver")"
    }

    static func color(_ name: String) -> Color {
        Color(hex: hex[name] ?? "#8E8E93")
    }

}


private struct RobotPicture: View {
    let color: String
    let size: CGFloat
    let state: RobotState
    var ring = false
    var phase: Double = 0

    private var resting: Bool {
        switch state {
        case .sleeping, .drowsy, .poweringDown: return true
        default: return false
        }
    }

    var body: some View {
        Image(RobotPalette.picture(color, size: size))
            .resizable()
            .scaledToFit()
            .opacity(resting ? 0.6 : 1)
            .scaleEffect(ring ? 0.8 : 1)
            .offset(y: sin(phase * 2.4) * size * 0.03)
            .overlay {
                if ring {
                    Circle()
                        .trim(from: 0, to: 0.3)
                        .stroke(RobotPalette.color(color), style: StrokeStyle(lineWidth: max(1.5, size * 0.05), lineCap: .round))
                        .rotationEffect(.radians(phase * 3))
                        .padding(size * 0.03)
                }
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct RobotAvatar: View {
    let color: String
    var size: CGFloat = 52
    var state: RobotState = .idle
    /// Opt-in: many moving faces at once cost battery.
    var animated: Bool = false
    var comets: Bool = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.mascotMotionBudget) private var motionBudget

    var body: some View {
        if animated, let motionBudget {
            MascotMotionTurn(budget: motionBudget) { moving in face(moving: moving) }
        } else {
            face(moving: animated)
        }
    }

    private func face(moving: Bool) -> some View {
        let live = moving && !reduceMotion && scenePhase == .active
        return TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !live)) { timeline in
            RobotPicture(
                color: color, size: size, state: state, ring: comets,
                phase: live ? timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3600) : 0
            )
        }
    }
}

/// How many opted-in faces may move at once on one screen.
///
/// Each moving face is its own 30 fps Canvas. Comfortable Home animates
/// every working bot, so twenty working bots were twenty of them, about 600
/// draws a second, for faces that all say "working". Under a budget the
/// first `limit` faces to come on screen move (`MotionTurns`); the others
/// hold their resting frame and take a turn as soon as a moving face leaves
/// the screen or settles. Faces outside a budget (the island, a profile, a
/// chat's header) move as before, and Reduce Motion and the scene phase
/// still stop every face.
@MainActor
final class MascotMotionBudget {
    private var turns: MotionTurns<ObjectIdentifier>
    private var tickets: [ObjectIdentifier: MascotMotionTicket] = [:]

    init(limit: Int) {
        turns = MotionTurns(limit: limit)
    }

    fileprivate func ask(_ ticket: MascotMotionTicket) {
        let id = ObjectIdentifier(ticket)
        tickets[id] = ticket
        turns.ask(id)
        handOut()
    }

    fileprivate func leave(_ ticket: MascotMotionTicket) {
        let id = ObjectIdentifier(ticket)
        tickets[id] = nil
        turns.leave(id)
        ticket.moving = false
        handOut()
    }

    private func handOut() {
        for (id, ticket) in tickets {
            let moves = turns.moves(id)
            if ticket.moving != moves { ticket.moving = moves }
        }
    }
}

/// One face's place under a `MascotMotionBudget`. Its own object, so a
/// turn changing hands redraws only the faces it moves between.
@MainActor
private final class MascotMotionTicket: ObservableObject {
    @Published var moving = false
}

/// Asks for a turn while the face is on screen and wants to move, and gives
/// it back when the face leaves or settles (`RobotAvatar` then draws without
/// this view).
private struct MascotMotionTurn<Face: View>: View {
    let budget: MascotMotionBudget
    let face: (Bool) -> Face
    @StateObject private var ticket = MascotMotionTicket()

    var body: some View {
        face(ticket.moving)
            .onAppear { budget.ask(ticket) }
            .onDisappear { budget.leave(ticket) }
    }
}

private struct MascotMotionBudgetKey: EnvironmentKey {
    static let defaultValue: MascotMotionBudget? = nil
}

extension EnvironmentValues {
    var mascotMotionBudget: MascotMotionBudget? {
        get { self[MascotMotionBudgetKey.self] }
        set { self[MascotMotionBudgetKey.self] = newValue }
    }
}

/// The resting face, for widgets and Live Activities, which render snapshots.
struct RobotFaceStill: View {
    let color: String
    var state: RobotState = .idle
    var size: CGFloat = 52
    var comets: Bool = false
    var at: Date = Date()

    var body: some View {
        RobotPicture(
            color: color, size: size, state: state, ring: comets,
            phase: comets ? at.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3600) : 0
        )
    }
}

/// The person, not a bot — the roster header and the settings row. A letter
/// rather than a mascot, deliberately: the mascots mean "this is a bot", and
/// giving the human one too would blur the only distinction the roster makes.
struct ProfileAvatar: View {
    let name: String
    var size: CGFloat = 34

    var body: some View {
        Circle()
            .fill(RobotPalette.color("green"))
            .frame(width: size, height: size)
            .overlay {
                Text(initial)
                    .font(.system(size: size * 0.45, weight: .semibold))
                    .foregroundStyle(.white)
            }
    }

    private var initial: String {
        String(name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased()
    }
}

extension Color {
    init(hex: String) {
        var value: UInt64 = 0
        Scanner(string: hex.replacingOccurrences(of: "#", with: "")).scanHexInt64(&value)
        self.init(
            .sRGB,
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255,
            opacity: 1
        )
    }

    /// Linear mix in sRGB, matching the `mix()` the desktop uses to build its
    /// gradient stops. Not perceptually correct, and deliberately so: the
    /// point is to land on the same colours as the other screen.
    func mixed(with other: Color, amount: Double) -> Color {
        #if canImport(UIKit)
        let a = UIColor(self), b = UIColor(other)
        var ar: CGFloat = 0, ag: CGFloat = 0, ab: CGFloat = 0, aa: CGFloat = 0
        var br: CGFloat = 0, bg: CGFloat = 0, bb: CGFloat = 0, ba: CGFloat = 0
        a.getRed(&ar, green: &ag, blue: &ab, alpha: &aa)
        b.getRed(&br, green: &bg, blue: &bb, alpha: &ba)
        let t = CGFloat(amount)
        return Color(
            .sRGB,
            red: Double(ar + (br - ar) * t),
            green: Double(ag + (bg - ag) * t),
            blue: Double(ab + (bb - ab) * t),
            opacity: 1
        )
        #else
        return self
        #endif
    }
}
