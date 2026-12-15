import XCTest

final class GlassesUITests: XCTestCase {
    @MainActor
    func testWalkieOpensWithoutAskingForSpeechBeforeUse() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-store-preview", "-threads-preview", "-open-walkie",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        let listen = app.buttons["Conversación continua"]
        XCTAssertTrue(listen.waitForExistence(timeout: 15))
        XCTAssertTrue(listen.isHittable)
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertFalse(system.alerts.firstMatch.waitForExistence(timeout: 2))
        app.buttons["Close Walkie"].tap()
        XCTAssertTrue(listen.waitForNonExistence(timeout: 5))
    }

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
        let mode = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Responder como")).firstMatch
        XCTAssertTrue(mode.waitForExistence(timeout: 5))
        mode.tap()
        let mechanic = app.buttons["Mecánico"].firstMatch
        XCTAssertTrue(mechanic.waitForExistence(timeout: 5))
        mechanic.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Mecánico", "Mecánico")).firstMatch.waitForExistence(timeout: 5))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "lentes"
        shot.lifetime = .keepAlways
        add(shot)
        app.buttons["Cerrar"].tap()
        XCTAssertTrue(more.waitForExistence(timeout: 5))
    }
}
