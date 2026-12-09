import XCTest
@testable import CompanionCore

final class ToolStepLabelTests: XCTestCase {
    private func step(_ name: String, label: String? = nil, summary: String? = nil) -> ToolActivity {
        var tool = ToolActivity(name: name, ok: true)
        tool.stepLabel = label
        tool.summary = summary
        return tool
    }

    func testNamesAStepTheWayDesktopDoes() {
        XCTAssertEqual(toolStepLabel(step("execute")), "Run a command")
        XCTAssertEqual(toolStepLabel(step("Bash")), "Run a command")
        XCTAssertEqual(toolStepLabel(step("mcp__agents__web_search")), "Search the web")
        XCTAssertEqual(toolStepLabel(step("mcp__playwright__browser_click")), "Use the browser")
        XCTAssertEqual(toolStepLabel(step("mcp__composio__GMAIL_SEND_EMAIL")), "Send email")
        XCTAssertEqual(toolStepLabel(step("mcp__agents__session_search")), "Session search")
        XCTAssertEqual(toolStepLabel(step("ToolSearch")), "Tool search")
    }

    func testKeepsTheComputersOwnWords() {
        XCTAssertEqual(toolStepLabel(step("x", label: "Sent to Calls")), "Sent to Calls")
        XCTAssertEqual(toolStepLabel(step("/bin/zsh -lc ls", summary: "ls")), "Run a command")
        XCTAssertEqual(toolStepLabel(step("Llamadas respondió")), "Llamadas respondió")
    }

    func testDecodesTheWireLabel() throws {
        let json = #"{"name":"x","ok":true,"label":"Fetched the page","summary":"curl"}"#
        let tool = try JSONDecoder().decode(ToolActivity.self, from: Data(json.utf8))
        XCTAssertEqual(tool.stepLabel, "Fetched the page")
        XCTAssertEqual(tool.summary, "curl")
    }

    func testDescribesARunLikeDesktop() {
        let run = [step("read"), step("Read"), step("web_search"), step("edit"), step("think")]
        XCTAssertEqual(describeRun(run), "5 steps · Read a file ×2, Search the web, Edit a file +1 more")
    }
}

final class ConversationNarrationTests: XCTestCase {
    func testAConversationKeepsTheBotsWorkingNotesInViewLikeDesktop() {
        let ask = Message(id: "ask", role: .user, kind: .text, at: 0)
        var note = Message(id: "note", role: .bot, kind: .text, at: 1_000)
        note.turnId = "t"
        var answer = Message(id: "answer", role: .bot, kind: .text, at: 40_000)
        answer.turnId = "t"
        answer.turnTerminal = true
        let messages = [ask, note, answer]
        XCTAssertEqual(transcriptRows(messages, detail: .hidden, foldsNarration: false).map(\.id), ["ask", "note", "answer"])
        XCTAssertEqual(transcriptRows(messages, detail: .hidden).count, 3)
        if case let .assistantTurn(fold) = transcriptRows(messages, detail: .hidden)[1] {
            XCTAssertEqual(fold.messages.map(\.id), ["note"])
        } else {
            XCTFail("a room still folds the notes")
        }
    }
}
