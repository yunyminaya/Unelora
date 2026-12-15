import Foundation

/// The files the glasses share over their own Wi-Fi, listed at `/files/media.config`.
public enum GlassesMedia {
    public enum Kind: Equatable, Sendable { case photo, video, audio }

    public struct File: Equatable, Sendable {
        public let name: String
        public let kind: Kind
    }

    private static let kinds: [String: Kind] = [
        "jpg": .photo, "jpeg": .photo, "png": .photo, "heic": .photo,
        "mp4": .video, "mov": .video, "m4v": .video, "avi": .video,
        "opus": .audio, "mp3": .audio, "wav": .audio, "m4a": .audio, "aac": .audio, "pcm": .audio,
    ]

    /// The vendor does not document the list's format, so any file name with a known extension counts, once.
    public static func files(manifest: String) -> [File] {
        var seen = Set<String>()
        return manifest
            .components(separatedBy: CharacterSet(charactersIn: "\r\n\t\",;|<>{}[]=/\\"))
            .compactMap { piece in
                let name = piece.trimmingCharacters(in: .whitespaces)
                guard !name.hasPrefix("."), let kind = kinds[(name as NSString).pathExtension.lowercased()],
                      seen.insert(name).inserted else { return nil }
                return File(name: name, kind: kind)
            }
    }

    /// Deleting wipes everything, so it is allowed only when the glasses hold exactly what was copied.
    public static func safeToDelete(copied: Int, onGlasses: Int) -> Bool { copied > 0 && copied == onGlasses }

    /// Emptied glasses can reuse a name, and a remembered one would then pass for already copied.
    public static func stillThere(_ names: Set<String>, in files: [File]) -> Set<String> {
        names.intersection(files.map(\.name))
    }

    public static let manifestName = "media.config"

    /// Only an address on the glasses' own network: the address comes from the device over Bluetooth.
    public static func url(host: String, file: String) -> URL? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { UInt8($0) }
        guard parts.count == 4, let a = parts[0], let b = parts[1], parts[2] != nil, parts[3] != nil,
              a == 10 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) else { return nil }
        var address = URLComponents()
        address.scheme = "http"
        address.host = host
        address.path = "/files/" + file
        return address.url
    }
}
