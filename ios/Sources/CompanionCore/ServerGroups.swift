import Foundation

/// One of the owner's other servers joined in a group (server/server-links.ts). It carries no key and no address,
/// only the other server's host name, so the phone can switch to it when it is paired there too.
public struct ServerGroupLink: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let group: String
    public let name: String
    public let createdAt: Double
    public let host: String?
}

/// What Settings → Server groups shows: the links, the only-encrypted switch, and whether this server can make or take a code.
public struct ServerGroups: Codable, Equatable, Sendable {
    public var links: [ServerGroupLink]
    public var encryptedOnly: Bool
    public var reachable: Bool
    public var coordinator: String?
}

public struct ServerGroupCode: Codable, Equatable, Sendable {
    public let code: String
    public let expiresAt: Double
}

private struct ServerGroupJoined: Codable { let link: ServerGroupLink }

extension CompanionClient {
    private func groupCall<T: Decodable>(_ method: String, _ path: String, body: [String: Any]? = nil, as type: T.Type) async throws -> T {
        let (data, response) = try await perform(try makeRequest(method, path, body: body))
        try Self.check(response, data)
        return try JSONDecoder().decode(type, from: data)
    }

    public func serverGroups() async throws -> ServerGroups {
        try await groupCall("GET", "/api/server-links", as: ServerGroups.self)
    }

    /// A one-use code, good for 15 minutes, that another of the owner's servers joins with.
    public func openServerGroup(group: String, name: String) async throws -> ServerGroupCode {
        try await groupCall("POST", "/api/server-links/invite", body: ["group": group, "name": name], as: ServerGroupCode.self)
    }

    public func joinServerGroup(code: String, name: String) async throws -> ServerGroupLink {
        try await groupCall("POST", "/api/server-links/join", body: ["code": code, "name": name], as: ServerGroupJoined.self).link
    }

    public func leaveServerGroup(id: String) async throws {
        guard !id.isEmpty, id.allSatisfy({ $0.isHexDigit || $0 == "-" }) else { throw APIError.badURL }
        let (data, response) = try await perform(try makeRequest("DELETE", "/api/server-links/\(id)"))
        try Self.check(response, data)
    }

    public func setServerGroupsEncryptedOnly(_ on: Bool) async throws -> ServerGroups {
        try await groupCall("POST", "/api/server-links/encrypted-only", body: ["on": on], as: ServerGroups.self)
    }
}
