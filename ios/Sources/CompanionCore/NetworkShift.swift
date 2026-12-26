import Foundation

/// The network the phone is using, reduced to what decides whether an open stream can still be alive.
public enum NetworkPath: Equatable, Sendable {
    case none
    case wifi
    case cellular
    case wired
    case other
}

/// Tells when to redial at once instead of waiting: a stream opened over the previous network is dead, but iOS
/// reports it only when the stream's 90-second idle timeout runs out.
public struct NetworkShift: Equatable, Sendable {
    private var last: NetworkPath?

    public init() {}

    public mutating func shouldRedial(on path: NetworkPath) -> Bool {
        defer { last = path }
        guard let last, path != .none else { return false }
        return path != last
    }
}

public enum ConnectionNotice {
    /// A drop shorter than this says nothing, as on the Mac.
    public static let quietSeconds: Double = 4
}
