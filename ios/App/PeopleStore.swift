import Foundation
import UIKit

struct KnownPerson: Codable, Identifiable {
    let id: UUID
    let name: String
    let fileName: String
}

@MainActor
final class PeopleStore {
    static let shared = PeopleStore()

    private var folder: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("People", isDirectory: true)
    }

    private var indexURL: URL { folder.appendingPathComponent("people.json") }

    func people() -> [KnownPerson] {
        guard let data = try? Data(contentsOf: indexURL),
              let list = try? JSONDecoder().decode([KnownPerson].self, from: data)
        else { return [] }
        return list
    }

    func image(for person: KnownPerson) -> UIImage? {
        UIImage(contentsOfFile: folder.appendingPathComponent(person.fileName).path)
    }

    func save(name: String, jpeg: Data) throws {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let person = KnownPerson(id: UUID(), name: trimmed, fileName: "\(UUID().uuidString).jpg")
        try jpeg.write(to: folder.appendingPathComponent(person.fileName))
        var list = people()
        list.append(person)
        try JSONEncoder().encode(list).write(to: indexURL)
    }
}
