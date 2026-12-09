import XCTest

final class StoreShotsUITests: XCTestCase {
    private var lang: String { ProcessInfo.processInfo.environment["SHOT_LANG"] ?? "en" }
    private var locale: String { lang == "es" ? "es_MX" : "en_US" }

    @MainActor
    private func launch(_ extra: [String]) -> XCUIApplication {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = ["-store-preview"] + extra + [
            "-AppleLanguages", "(\(lang))", "-AppleLocale", locale,
            "-companion.prefs.islandIntro", "never",
            "-companion.prefs.rosterDensity", "comfortable",
            "-companion.prefs.liveDisclosureShown", "YES",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"]
        app.launch()
        if app.buttons["Connect computer"].waitForExistence(timeout: 2) { app.terminate(); app.launch() }
        sleep(2)
        return app
    }

    @MainActor
    private func shot(_ name: String, _ app: XCUIApplication) {
        sleep(2)
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    @MainActor
    private func openBot(_ name: String, _ app: XCUIApplication) {
        let input = app.descendants(matching: .any)["message-input"]
        let row = app.staticTexts[name].firstMatch
        _ = row.waitForExistence(timeout: 10)
        for _ in 0..<3 where !input.exists {
            if row.exists { row.tap() }
            _ = input.waitForExistence(timeout: 3)
        }
    }

    @MainActor
    private func openGmail(_ app: XCUIApplication) {
        let toggle = app.buttons["threads-toggle.preview-pepper"]
        if toggle.waitForExistence(timeout: 10) { toggle.tap() }
        let gmail = app.buttons["thread.preview-gmail"]
        if gmail.waitForExistence(timeout: 5) { gmail.tap() }
    }

    @MainActor func test01Roster() {
        let app = launch(["-roster-preview"])
        shot("01-equipo", app)
    }

    @MainActor func test02Approval() {
        let app = launch(["-approval-preview"])
        openBot("Kiwi", app)
        shot("02-aprobacion", app)
    }

    @MainActor func test03Question() {
        let app = launch(["-approval-preview"])
        openBot("Mochi", app)
        shot("03-pregunta", app)
    }

    @MainActor func test04Threads() {
        let app = launch(["-threads-preview"])
        let toggle = app.buttons["threads-toggle.preview-pepper"]
        if toggle.waitForExistence(timeout: 10) { toggle.tap() }
        shot("04-hilos", app)
    }

    @MainActor func test05LiveCall() {
        let app = launch(["-threads-preview", "-live-call-preview"])
        openGmail(app)
        let start = app.buttons["live-call-start"]
        if start.waitForExistence(timeout: 5) { start.tap() }
        _ = app.otherElements["live-call-bar"].waitForExistence(timeout: 8)
        sleep(4)
        shot("05-llamada", app)
    }

    @MainActor func test06Goals() {
        let app = launch(["-threads-preview", "-goals-preview", "-open-profile"])
        openGmail(app)
        let goals = app.buttons[lang == "es" ? "Metas" : "Goals"]
        for _ in 0..<4 where !(goals.exists && goals.isHittable) { app.swipeUp() }
        if goals.exists { goals.tap() }
        shot("06-metas", app)
    }

    @MainActor func test07Images() {
        let app = launch(["-images-preview"])
        let input = app.descendants(matching: .any)["message-input"]
        if !input.waitForExistence(timeout: 3) {
            let row = app.cells.firstMatch
            if row.exists { row.tap() }
        }
        shot("07-imagenes", app)
    }

    @MainActor func test08Chat() {
        let app = launch(["-chat-presentation-preview"])
        let input = app.descendants(matching: .any)["message-input"]
        if !input.waitForExistence(timeout: 3) {
            let row = app.cells.firstMatch
            if row.exists { row.tap() }
        }
        shot("08-chat", app)
    }

    @MainActor func test09Memory() {
        let app = launch(["-threads-preview", "-memory-preview", "-open-profile"])
        openGmail(app)
        shot("09-perfil", app)
    }
}
