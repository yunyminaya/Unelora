import XCTest

final class GoalsUITests: XCTestCase {
    @MainActor
    func testReadsPausesAnswersAndRemovesGoals() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-store-preview", "-threads-preview", "-goals-preview", "-open-profile",
                               "-AppleLanguages", "(es)", "-AppleLocale", "es_US",
                               "-companion.prefs.islandIntro", "never", "-companion.prefs.rosterDensity", "comfortable",
                               "-companion.onboarding.welcomeSeen", "YES", "-companion.onboarding.notificationsSeen", "YES"]
        app.launch()
        let toggle = app.buttons["threads-toggle.preview-pepper"]
        if !toggle.waitForExistence(timeout: 10) { app.terminate(); app.launch() }
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        app.swipeUp()
        toggle.tap()
        let thread = app.buttons["thread.preview-gmail"]
        XCTAssertTrue(thread.waitForExistence(timeout: 5))
        if thread.frame.midY > app.frame.height * 0.8 { app.swipeUp() }
        record("hilos", app)
        thread.tap()
        let goals = app.buttons["Metas"]
        _ = goals.waitForExistence(timeout: 3)
        record("perfil", app)
        for _ in 0..<4 where !(goals.exists && goals.isHittable) { app.swipeUp() }
        XCTAssertTrue(goals.waitForExistence(timeout: 5))
        goals.tap()
        XCTAssertTrue(app.staticTexts["Ten new customers"].waitForExistence(timeout: 5))
        record("metas", app)
        app.buttons["Pausar"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Reanudar"].waitForExistence(timeout: 5))
        let friday = app.buttons["Friday"]
        if !friday.isHittable { app.swipeUp() }
        friday.tap()
        XCTAssertTrue(friday.waitForNonExistence(timeout: 5))
        record("respondida", app)
        app.staticTexts["Ten new customers"].swipeLeft()
        app.buttons["Eliminar"].firstMatch.tap()
        record("confirmar", app)
        app.buttons.matching(identifier: "Eliminar").allElementsBoundByIndex.last?.tap()
        XCTAssertTrue(app.staticTexts["Ten new customers"].waitForNonExistence(timeout: 5))
    }

    @MainActor
    private func record(_ name: String, _ app: XCUIApplication) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
