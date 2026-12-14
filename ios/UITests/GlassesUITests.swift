import XCTest

final class GlassesUITests: XCTestCase {
    @MainActor
    func testOpenGlassesWithoutHardware() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-store-preview", "-threads-preview", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never", "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        let threads = app.buttons["threads-toggle.preview-pepper"]
        XCTAssertTrue(threads.waitForExistence(timeout: 20))
        threads.tap()
        let chat = app.buttons["thread.preview-gmail"]
        XCTAssertTrue(chat.waitForExistence(timeout: 8))
        chat.tap()
        let more = app.buttons["More"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        let status = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Estado de las gafas")).firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        status.tap()
        XCTAssertTrue(app.buttons["Conectar"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Grabar video"].exists)
        app.buttons["Cerrar"].tap()
        XCTAssertTrue(more.waitForExistence(timeout: 5))
    }
}
