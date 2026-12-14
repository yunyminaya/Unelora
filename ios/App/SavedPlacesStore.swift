import Foundation
import CoreLocation

struct SavedPlace: Codable, Identifiable {
    let id: UUID
    let name: String
    let latitude: Double
    let longitude: Double
}

@MainActor
final class SavedPlacesStore {
    static let shared = SavedPlacesStore()

    private var url: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("saved-places.json")
    }

    func places() -> [SavedPlace] {
        guard let data = try? Data(contentsOf: url),
              let list = try? JSONDecoder().decode([SavedPlace].self, from: data)
        else { return [] }
        return list
    }

    func save(name: String, location: CLLocation) throws {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var list = places()
        list.append(SavedPlace(
            id: UUID(), name: trimmed,
            latitude: location.coordinate.latitude, longitude: location.coordinate.longitude
        ))
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(list).write(to: url)
    }
}
