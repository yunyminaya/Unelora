import XCTest

final class CardParityUITests: XCTestCase {
    @MainActor
    private func save(_ name: String) {
        sleep(2)
        guard let dir = ProcessInfo.processInfo.environment["PARITY_SHOTS"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation
            .write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @MainActor func testActivityRun() { run(prefix: "oculto", detail: "hidden") }
    @MainActor func testActivityRunReduced() { run(prefix: "reducido", detail: "reduced") }

    @MainActor private func run(prefix: String, detail: String) {
        let app = XCUIApplication()
        app.launchArguments = ["-store-preview", "-activity-preview", "-companion.prefs.activityDetail", detail,
            "-AppleLanguages", "(es)", "-AppleLocale", "es_MX",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES",
            "-companion.prefs.liveDisclosureShown", "YES"]
        app.launch()
        let row = app.staticTexts["Ada"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        _ = app.descendants(matching: .any)["message-input"].waitForExistence(timeout: 5)
        save("\(prefix)-1-chat")
        let turn = app.buttons["assistant-turn.t1"]
        if turn.waitForExistence(timeout: 3) { turn.tap(); save("\(prefix)-2-turno") }
        save("\(prefix)-0-tarjetas2")
        app.swipeDown()
        save("\(prefix)-0-tarjetas")
        app.swipeDown(); app.swipeDown()
        let run = app.buttons.matching(NSPredicate(format: "label CONTAINS 'pasos'")).firstMatch
        if run.waitForExistence(timeout: 3) { run.tap(); save("\(prefix)-3-pasos") }
    }
}
