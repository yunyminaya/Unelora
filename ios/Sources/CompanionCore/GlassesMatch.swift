import Foundation

/// Which nearby Bluetooth devices are Unelora glasses.
public enum GlassesMatch {
    /// The services the glasses SDK talks to, as found in its binary.
    public static let serviceIDs = [
        "7905FFF0-B5CE-4E99-A40F-4B1E122D00D0",
        "6E40FFF0-B5A3-F393-E0A9-E50E24DCCA9E",
        "DE5BF728-D711-4E47-AF26-65E3012A5DC7",
    ]

    static let namePrefixes = [
        "HeyCyan", "Demabon", "DM-0", "DM0", "X01", "AX0", "CY0", "CY 0", "M01", "M02", "M08", "W610", "W61", "A06", "A07", "A08",
        "AG01", "AG1", "AIMB", "AITOPIA", "AR500", "GL01", "L01", "O_", "P02", "Q01", "S10", "V03",
    ]

    public static func isGlasses(name: String?, services: [String]) -> Bool {
        let wanted = Set(serviceIDs.map { $0.uppercased() })
        if services.contains(where: { wanted.contains($0.uppercased()) }) { return true }
        guard let name, !name.isEmpty else { return false }
        let lower = name.lowercased()
        if ["unelora", "heycyan", "demabon", "glasses", "gafas", "lentes"].contains(where: lower.contains) { return true }
        return namePrefixes.contains { lower.hasPrefix($0.lowercased()) }
    }

    /// The names seen while looking, strongest signal first, for the message when none matched.
    public static func nearbySummary(_ seen: [String: Int], limit: Int = 5) -> String {
        seen.sorted { $0.value > $1.value }.prefix(limit).map(\.key).joined(separator: ", ")
    }
}
