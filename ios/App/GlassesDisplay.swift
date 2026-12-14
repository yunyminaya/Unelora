import Foundation

@MainActor
final class GlassesDisplay {
    func show(_ text: String) async {}
    func stop() async {}
}
