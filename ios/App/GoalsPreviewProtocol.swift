#if DEBUG
import Foundation

final class GoalsPreviewProtocol: URLProtocol {
    private static var status = "active"
    private static var removed = false
    private static var answered = false

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let path = request.url?.path ?? ""
        let method = request.httpMethod ?? "GET"
        if path == "/api/events" {
            reply(type: "text/event-stream", "data: {\"kind\":\"hello\",\"cursor\":\"goals-preview:1\",\"resumed\":true}\n\n", finish: false)
            return
        }
        if path == "/api/long-goals/preview-sales", method == "PATCH" {
            Self.status = Self.status == "active" ? "paused" : "active"
            reply("{\"goal\":\(Self.sales)}")
        } else if path == "/api/long-goals/preview-sales", method == "DELETE" {
            Self.removed = true
            reply("{\"ok\":true}")
        } else if path.hasSuffix("/messages"), method == "POST" {
            Self.answered = true
            reply("{\"ok\":true}")
        } else if path.hasSuffix("/goals") {
            reply("{\"goals\":[\((Self.removed ? [] : [Self.sales]).appending(Self.site).joined(separator: ","))]}")
        } else if path == "/api/tts/voices" {
            reply("{\"voices\":[]}")
        } else if path == "/api/instances" {
            reply("{\"instances\":[]}")
        } else {
            reply("{}")
        }
    }

    private static func goal(_ id: String, _ title: String, _ outcome: String, _ status: String, _ progress: Int, _ rest: String) -> String {
        "{\"id\":\"\(id)\",\"botId\":\"preview-pepper\",\"threadId\":\"preview-gmail\",\"title\":\"\(title)\",\"outcome\":\"\(outcome)\",\"category\":\"work\",\"status\":\"\(status)\",\"progress\":\(progress),\"everyHours\":24,\"history\":[],\"createdAt\":1,\"updatedAt\":1\(rest)}"
    }

    private static var sales: String {
        goal("preview-sales", "Ten new customers", "Ten signed customers this month", status, 40, ",\"nextStep\":\"Write to the three warm leads\",\"plan\":[{\"text\":\"List the leads\",\"done\":true},{\"text\":\"Draft the message\",\"done\":false}]")
    }

    private static var site: String {
        goal("preview-site", "Site always up", "No outage longer than an hour", answered ? "active" : "asking", 70, ",\"watch\":{\"url\":\"https://example.com\"}" + (answered ? "" : ",\"question\":{\"text\":\"Which day suits the change?\",\"options\":[\"Monday\",\"Friday\"],\"at\":1}"))
    }

    private func reply(type: String = "application/json", _ body: String, finish: Bool = true) {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        if finish { client?.urlProtocolDidFinishLoading(self) }
    }
}

private extension Array {
    func appending(_ element: Element) -> [Element] { self + [element] }
}
#endif
