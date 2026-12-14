import Foundation
import XCTest
@testable import CompanionCore

private final class FeedStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var reply = Data("{}".utf8)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requests.append(request)
        let response = HTTPURLResponse(
            url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.reply)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class PersonalFeedsClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        FeedStub.requests = []
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FeedStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    override func tearDown() {
        session.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testInboxDecodesLinesAndIgnoresFieldsItDoesNotShow() async throws {
        FeedStub.reply = Data("""
        {"botId":null,"threadId":null,"anchor":"l1","rows":[
          {"id":"l1","kind":"ask","tab":"needs-you","from":{"name":"Ventas","botId":"b1"},
           "origin":{"botId":"b1","threadId":"t1","title":"Pedido 42"},"text":"¿Envío el correo?",
           "at":1797283999000,"unread":true,"reason":"asked","card":{"anything":1}},
          {"id":"l2","kind":"result","tab":"info","from":{"name":"Informe"},"text":"Listo","at":1797283000000,"unread":false}
        ]}
        """.utf8)
        let page = try await client.inbox()
        XCTAssertEqual(FeedStub.requests.last?.httpMethod, "GET")
        XCTAssertEqual(FeedStub.requests.last?.url?.path, "/api/inbox")
        XCTAssertEqual(page.rows.map(\.id), ["l1", "l2"])
        XCTAssertTrue(page.rows[0].waitsOnPerson)
        XCTAssertEqual(page.rows[0].origin?.threadId, "t1")
        XCTAssertNil(page.rows[1].origin)
        XCTAssertFalse(page.rows[1].waitsOnPerson)
    }

    func testMarkingALinePostsItsVerb() async throws {
        FeedStub.reply = Data(#"{"rows":[]}"#.utf8)
        _ = try await client.markInbox(line: "l1", .done)
        _ = try await client.markInbox(line: "l1", .unread)
        _ = try await client.markInboxAllRead()
        XCTAssertEqual(FeedStub.requests.map(\.httpMethod), ["POST", "POST", "POST"])
        XCTAssertEqual(FeedStub.requests.map { $0.url?.path }, ["/api/inbox/l1/done", "/api/inbox/l1/unread", "/api/inbox/read-all"])
    }

    func testNotificationsDecodeAndMark() async throws {
        FeedStub.reply = Data("""
        {"notifications":[{"id":"n1","kind":"done","botId":"b1","botName":"Ventas","threadId":"t1",
          "title":"Ventas","body":"Terminé","at":1797283999000,"read":false,"avatarUrl":"/x.png"}]}
        """.utf8)
        let entries = try await client.notifications()
        XCTAssertEqual(entries.map(\.id), ["n1"])
        XCTAssertFalse(entries[0].read)
        FeedStub.reply = Data(#"{"ok":true}"#.utf8)
        try await client.markNotificationRead(id: "n1")
        try await client.markNotificationsAllRead()
        try await client.clearNotifications()
        XCTAssertEqual(FeedStub.requests.dropFirst().map { $0.url?.path },
                       ["/api/notifications/n1/read", "/api/notifications/read-all", "/api/notifications/clear"])
    }
}
