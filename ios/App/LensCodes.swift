import CompanionCore
import Foundation
import Vision

/// Reads QR and bar codes on this phone, more exactly than a model reads them from the picture.
enum LensCodes {
    static func read(_ photo: Data) async -> [String] {
        await Task.detached(priority: .userInitiated) {
            let request = VNDetectBarcodesRequest()
            guard (try? VNImageRequestHandler(data: photo).perform([request])) != nil else { return [] }
            return (request.results ?? []).compactMap(\.payloadStringValue)
        }.value
    }

    /// What goes with a photo: the codes in it and the chosen trade.
    static func context(for photo: Data) async -> String {
        let mode = UserDefaults.standard.string(forKey: LensMode.storageKey).flatMap(LensMode.init(rawValue:)) ?? .general
        return [LensMode.codesNote(await read(photo)), mode.hint].compactMap { $0 }.map { "\n\n" + $0 }.joined()
    }
}
