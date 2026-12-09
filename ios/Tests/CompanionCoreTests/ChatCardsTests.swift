import XCTest
@testable import CompanionCore

final class ChatCardsTests: XCTestCase {
    private func decode(_ json: String) throws -> Message {
        try JSONDecoder().decode(Message.self, from: Data(json.utf8))
    }

    func testReadsAConnectorAsTheComputerSendsIt() throws {
        let message = try decode(#"{"id":"c","at":1,"role":"bot","kind":"connector","text":"Conecta Twilio para continuar.","connector":{"slug":"twilio","label":"Twilio","description":"SMS","status":"connected","resumeKey":"k","resumed":true}}"#)
        XCTAssertEqual(message.kind, .connector)
        XCTAssertEqual(message.connector?.label, "Twilio")
        XCTAssertTrue(message.connector?.connected == true)
    }

    func testAnErrorObjectDoesNotDropTheMessage() throws {
        let message = try decode(#"{"id":"c","at":1,"role":"bot","kind":"connector","connector":{"slug":"x","label":"X","error":{"key":"connectors.card.popupBlocked"}}}"#)
        XCTAssertEqual(message.connector?.label, "X")
        XCTAssertNil(message.connector?.error)
    }

    func testReadsASignInAndItsOutcome() throws {
        let message = try decode(#"{"id":"s","at":1,"role":"bot","kind":"signin","signIn":{"url":"https://elevenlabs.io/app/sign-in","site":"elevenlabs.io","place":"browser","done":true,"resumed":true}}"#)
        XCTAssertEqual(message.signIn?.site, "elevenlabs.io")
        XCTAssertEqual(message.signIn?.outcome, .done)
        XCTAssertFalse(message.signIn?.waits ?? true)
    }

    func testReadsACallRecordLength() throws {
        let message = try decode(#"{"id":"k","at":1,"role":"bot","kind":"call","call":{"callId":"x","seconds":273,"endReason":"hung-up"}}"#)
        XCTAssertEqual(message.call?.duration, "4:33")
    }

    func testReadsAWidgetTree() throws {
        let message = try decode(#"{"id":"w","at":1,"role":"bot","kind":"widget","widget":{"v":1,"root":{"type":"Card","id":"n1","title":"Tu resumen","children":[{"type":"Row","id":"n2","children":[{"type":"Text","id":"n3","value":"Rutina"},{"type":"Button","id":"n4","label":"Abrir","onClickAction":{"type":"open_thread","payload":{"botId":"b-1","threadId":"t-1"}}}]}]}}}"#)
        let root = try XCTUnwrap(message.widget?.root)
        XCTAssertEqual(root.string("title"), "Tu resumen")
        let button = root.children[0].children[1]
        XCTAssertEqual(button.threadTarget?.threadId, "t-1")
        XCTAssertEqual(root.children[0].inlineText, "Rutina · [Abrir]")
    }

    func testAButtonNeverOpensAnythingButAWebAddress() throws {
        let node = WidgetNode(["type": .string("Button"), "onClickAction": .object(["type": .string("open_url"), "payload": .object(["url": .string("file:///etc/passwd")])])])
        XCTAssertNil(node.url)
    }

    func testReadsAGoalRunBurstAppAndHandoff() throws {
        let goal = try decode(#"{"id":"g","at":1,"role":"bot","kind":"goal.run","goalRun":{"runId":"r","goal":"Informe","status":"working","coordinatorName":"Ada","turnCount":2,"maxTurns":8}}"#)
        XCTAssertEqual(goal.kind, .goalRun)
        XCTAssertEqual(goal.goalRun?.maxTurns, 8)
        let burst = try decode(#"{"id":"b","at":1,"role":"bot","kind":"burst","burst":{"burstId":"x","task":"T","phase":"running","total":10,"parallel":5,"modelName":"S","estimateMinutes":3,"counts":{"queued":3,"running":5,"done":2,"failed":0,"cancelled":0},"sample":[]}}"#)
        XCTAssertEqual(burst.burst?.counts.running, 5)
        let app = try decode(#"{"id":"a","at":1,"role":"bot","kind":"app","app":{"v":1,"title":"Calc","doc":"abc","rev":0}}"#)
        XCTAssertEqual(app.app?.hasDocument, true)
        let sent = try decode(#"{"id":"h","at":1,"role":"bot","kind":"activity","handoff":{"id":"1","state":"waiting","waitingOn":{"kind":"bot","name":"Mochi"},"at":1},"doneWhen":"pagada"}"#)
        XCTAssertEqual(sent.handoff?.waitingOnName, "Mochi")
        XCTAssertEqual(sent.doneWhen, "pagada")
    }

    func testAWidgetPressCarriesItsFormFields() throws {
        let message = try decode(#"{"id":"w","at":1,"role":"bot","kind":"widget","widget":{"v":1,"rev":2,"root":{"type":"Card","id":"n1","confirm":{"label":"Reservar","action":{"type":"book"}},"children":[{"type":"Input","id":"n2","name":"who","defaultValue":"Ana"},{"type":"Button","id":"n3","label":"Web","onClickAction":{"type":"open_url","payload":{"url":"https://x.com"}}}]}}}"#)
        let widget = try XCTUnwrap(message.widget)
        XCTAssertEqual(widget.rev, 2)
        XCTAssertEqual(widget.pressTargets["confirm"]?.scope, ["who"])
        XCTAssertNil(widget.pressTargets["n3"], "a link is opened on the phone, never sent to the bot")
    }

    func testStoppedTurnWords() {
        XCTAssertNil(stoppedTurnWords(toolName: "Bash", stoppedBy: nil))
        XCTAssertNotNil(stoppedTurnWords(toolName: "stopped: You stopped this.", stoppedBy: nil))
    }
}

final class WatchLinesTests: XCTestCase {
    private func decode(_ json: String) throws -> Message {
        try JSONDecoder().decode(Message.self, from: Data(json.utf8))
    }

    func testTheWatchGetsWhatTheChatShowsInShortForm() throws {
        let messages = try [
            decode(#"{"id":"u","at":1,"role":"user","kind":"text","text":"Hola"}"#),
            decode(#"{"id":"t","at":2,"role":"bot","kind":"activity","tool":{"name":"Bash","ok":true}}"#),
            decode(#"{"id":"c","at":3,"role":"bot","kind":"connector","connector":{"slug":"gmail","label":"Gmail"}}"#),
            decode(#"{"id":"b","at":4,"role":"bot","kind":"text","text":"Listo"}"#),
        ]
        let lines = watchLines(messages)
        XCTAssertEqual(lines.map(\.id), ["u", "c", "b"], "a hidden tool step stays off the watch too")
        XCTAssertEqual(lines[0].mine, true)
        XCTAssertEqual(lines[1].icon, "powerplug")
        XCTAssertEqual(lines[1].text, "Gmail")
    }

    func testLongLinesAndLongChatsAreCut() throws {
        let long = String(repeating: "a", count: 500)
        let messages = try (0..<20).map { try decode(#"{"id":"m\#($0)","at":\#($0),"role":"bot","kind":"text","text":"\#(long)"}"#) }
        let lines = watchLines(messages)
        XCTAssertEqual(lines.count, 12)
        XCTAssertEqual(lines.last?.text.count, 280)
    }
}
