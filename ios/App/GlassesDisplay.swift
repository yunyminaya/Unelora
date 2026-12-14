import Foundation
import MWDATCore
import MWDATDisplay

@MainActor
final class GlassesDisplay {
    private var session: DeviceSession?
    private var display: Display?

    func show(_ text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let wearables = Wearables.shared
        guard wearables.registrationState == .registered else { return }
        do {
            let target = try await readyDisplay(wearables: wearables)
            let view = FlexBox(direction: .column) {
                Text(String(trimmed.prefix(320)), style: .body)
            }
            try await target.send(view)
        } catch {
            await stop()
        }
    }

    private func readyDisplay(wearables: any WearablesInterface) async throws -> Display {
        if let display, display.state == .started { return display }
        await stop()
        let selector = AutoDeviceSelector(wearables: wearables, filter: { $0.supportsDisplay() })
        let session = try wearables.createSession(deviceSelector: selector)
        self.session = session
        try session.start()
        for await state in session.stateStream() {
            if state == .started { break }
            if state == .stopped { throw DisplayError.deviceDisconnected }
        }
        let display = try session.addDisplay()
        self.display = display
        display.start()
        for _ in 0..<40 where display.state != .started {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        guard display.state == .started else { throw DisplayError.displayError("La pantalla no arrancó.") }
        return display
    }

    func stop() async {
        display?.stop()
        session?.stop()
        display = nil
        session = nil
    }
}
