import Foundation
import XCTest
@testable import CompanionCore

private final class PushRequestStub: URLProtocol {
    static var responseBody = Data()
    static var statusCode = 200
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = request.httpBody ?? Self.readBody(from: request)
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.statusCode, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readBody(from request: URLRequest) -> Data? {
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class PhonePushTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        PushRequestStub.responseBody = Data(#"{"push":"on","device":{"platform":"apns","environment":"sandbox","kinds":["approval"],"mutedBots":[],"updatedAt":1}}"#.utf8)
        PushRequestStub.statusCode = 200
        PushRequestStub.capturedRequest = nil
        PushRequestStub.capturedBody = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PushRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(connection: Connection(name: "Test", host: "127.0.0.1", port: 8810), token: "paired-token", session: session)
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testTheDeviceTokenIsLowercaseHex() {
        XCTAssertEqual(PhonePushToken.hex(Data([0x00, 0xAB, 0x0F, 0xFF])), "00ab0fff")
    }

    func testRegistersTheTokenAndEnvironmentOnTheComputer() async throws {
        let token = String(repeating: "ab", count: 32)
        let answer = try await client.registerPush(apnsToken: token, environment: .sandbox)

        let request = try XCTUnwrap(PushRequestStub.capturedRequest)
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(request.url?.path, "/api/push/device")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(PushRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["platform"] as? String, "apns")
        XCTAssertEqual(body["token"] as? String, token)
        XCTAssertEqual(body["environment"] as? String, "sandbox")
        XCTAssertEqual(answer.push, "on")
    }

    func testAComputerWithoutPushStillAnswersPlainly() async throws {
        PushRequestStub.responseBody = Data(#"{"push":"no-account","device":null}"#.utf8)
        let answer = try await client.registerPush(apnsToken: String(repeating: "cd", count: 32), environment: .production)
        XCTAssertEqual(answer.push, "no-account")
    }

    func testTheEnvironmentComesFromTheProvisioningProfile() {
        func profile(_ value: String) -> Data {
            Data("garbage<plist><dict><key>Entitlements</key><dict><key>aps-environment</key><string>\(value)</string></dict></dict></plist>garbage".utf8)
        }
        XCTAssertEqual(PhonePushEnvironment(provisioningProfile: profile("development")), .sandbox)
        XCTAssertEqual(PhonePushEnvironment(provisioningProfile: profile("production")), .production)
        XCTAssertEqual(PhonePushEnvironment(provisioningProfile: nil), .production, "an App Store build carries no profile")
    }

    func testATapOnAPushOpensItsThread() {
        let userInfo: [AnyHashable: Any] = [
            "aps": ["alert": ["title": "Coordinador te necesita"]],
            "body": ["v": 1, "kind": "approval", "botId": "bot-1", "botName": "Coordinador", "threadId": "thread-1"],
        ]
        XCTAssertEqual(NotificationTarget(userInfo: userInfo), NotificationTarget(botId: "bot-1", threadId: "thread-1"))
    }

    func testATapOnALocalNotificationStillOpensItsThread() {
        XCTAssertEqual(NotificationTarget(userInfo: ["botId": "bot-2", "threadId": "thread-2", "kind": "done"]), NotificationTarget(botId: "bot-2", threadId: "thread-2"))
        XCTAssertNil(NotificationTarget(userInfo: ["aps": ["alert": "x"]]))
    }
}
