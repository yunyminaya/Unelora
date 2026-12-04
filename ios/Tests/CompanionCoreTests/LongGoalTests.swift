import Foundation
import XCTest
@testable import CompanionCore

private final class GoalRequestStub: URLProtocol {
    static var responseBody = Data()
    static var statusCode = 200
    static var captured: URLRequest?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.captured = request
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.statusCode, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class LongGoalTests: XCTestCase {
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        GoalRequestStub.statusCode = 200
        GoalRequestStub.captured = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [GoalRequestStub.self]
        client = CompanionClient(
            connection: Connection(name: "Test", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: URLSession(configuration: configuration)
        )
    }

    private func goal(_ id: String, parent: String? = nil, status: String = "active") -> String {
        let parentField = parent.map { ",\"parentId\":\"\($0)\"" } ?? ""
        return "{\"id\":\"\(id)\",\"botId\":\"b\",\"threadId\":\"t\",\"title\":\"\(id)\",\"outcome\":\"o\",\"category\":\"work\",\"status\":\"\(status)\",\"progress\":40,\"everyHours\":24,\"history\":[],\"createdAt\":1,\"updatedAt\":1\(parentField)}"
    }

    private func goals(_ list: [String]) -> Data { Data("{\"goals\":[\(list.joined(separator: ","))]}".utf8) }

    func testReadsABotsGoalsIncludingAStatusItDoesNotKnow() async throws {
        GoalRequestStub.responseBody = goals([goal("g1"), goal("g2", status: "later")])
        let loaded = try await client.goals(botId: "b")
        XCTAssertEqual(GoalRequestStub.captured?.url?.path, "/api/bots/b/goals")
        XCTAssertEqual(loaded.map(\.status), ["active", "later"])
    }

    func testChangesAndDeletesOneGoal() async throws {
        GoalRequestStub.responseBody = Data("{\"goal\":\(goal("g1", status: "paused"))}".utf8)
        let changed = try await client.setGoalStatus(id: "g1", status: "paused")
        XCTAssertEqual(changed.status, "paused")
        XCTAssertEqual(GoalRequestStub.captured?.httpMethod, "PATCH")
        XCTAssertEqual(GoalRequestStub.captured?.url?.path, "/api/long-goals/g1")
        GoalRequestStub.responseBody = Data("{\"ok\":true}".utf8)
        try await client.deleteGoal(id: "g1")
        XCTAssertEqual(GoalRequestStub.captured?.httpMethod, "DELETE")
    }

    func testAnOlderComputerThatRefusesIsAnError() async {
        GoalRequestStub.statusCode = 403
        GoalRequestStub.responseBody = Data("{\"error\":\"no\"}".utf8)
        do { _ = try await client.goals(botId: "b"); XCTFail("expected an error") } catch {}
    }

    func testSubGoalsFollowTheirParentAndNoneIsLost() throws {
        struct Answer: Decodable { var goals: [LongGoal] }
        let list = try JSONDecoder().decode(Answer.self, from: goals([goal("c", parent: "a"), goal("a"), goal("b"), goal("x", parent: "gone"), goal("y", parent: "z"), goal("z", parent: "y")])).goals
        XCTAssertEqual(LongGoal.inOrder(list).map(\.id), ["a", "c", "b", "x", "y", "z"])
    }
}
