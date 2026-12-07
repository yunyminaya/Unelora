// Unelora's senses on the iPhone: with each switch the owner turns on, the phone shares where they are, how they move
// and what Health knows (heart, oxygen, breathing, sleep, exercise) with their own computer, so agents can help with it.
// Nothing is read or sent for a switch that is off.
import CompanionCore
import CoreLocation
import CoreMotion
import HealthKit
import SwiftUI
import UIKit

enum SenseSwitch: String, CaseIterable, Identifiable {
    case location, motion, health
    var id: String { rawValue }
    var key: String { "senses.\(rawValue)" }
}

@MainActor
final class PhoneSenses: NSObject, ObservableObject, CLLocationManagerDelegate {
    static let shared = PhoneSenses()

    @Published private(set) var lastShared: Date?
    private weak var session: Session?
    private let locations = CLLocationManager()
    private let activity = CMMotionActivityManager()
    private let health = HKHealthStore()
    private var located: CheckedContinuation<CLLocation?, Never>?
    private var timer: Task<Void, Never>?

    func on(_ sense: SenseSwitch) -> Bool { UserDefaults.standard.bool(forKey: sense.key) }

    func attach(to session: Session) {
        self.session = session
        locations.delegate = self
        timer?.cancel()
        timer = Task { [weak self] in
            while !Task.isCancelled {
                await self?.share()
                try? await Task.sleep(for: .seconds(300))
            }
        }
    }

    /// Turning a switch on asks iOS for that permission once; turning all off takes back what was shared.
    func set(_ sense: SenseSwitch, _ value: Bool) async {
        UserDefaults.standard.set(value, forKey: sense.key)
        if value {
            switch sense {
            case .location: locations.requestWhenInUseAuthorization()
            case .motion: _ = await recentActivity(seconds: 60)
            case .health: try? await health.requestAuthorization(toShare: [], read: Self.healthReads)
            }
        }
        if SenseSwitch.allCases.allSatisfy({ !on($0) }) {
            try? await session?.liveRelayClient?.forgetSenses()
        } else {
            await share()
        }
    }

    func share() async {
        guard SenseSwitch.allCases.contains(where: on), let client = session?.liveRelayClient else { return }
        var reading: [String: Any] = ["at": Self.iso(.now), "device": UIDevice.current.userInterfaceIdiom == .pad ? "tablet" : "phone"]
        UIDevice.current.isBatteryMonitoringEnabled = true
        if UIDevice.current.batteryLevel >= 0 {
            reading["battery"] = ["percent": Double(UIDevice.current.batteryLevel * 100).rounded(),
                                  "charging": [.charging, .full].contains(UIDevice.current.batteryState)]
        }
        if on(.location), let place = await currentLocation() {
            reading["location"] = ["latitude": place.coordinate.latitude, "longitude": place.coordinate.longitude,
                                   "accuracyMeters": max(0, place.horizontalAccuracy), "at": Self.iso(place.timestamp)]
        }
        if on(.motion), CMMotionActivityManager.isActivityAvailable(),
           let recent = await recentActivity(seconds: 600) {
            reading["motion"] = recent.automotive ? "driving" : recent.cycling ? "cycling" : recent.running ? "running"
                : recent.walking ? "walking" : recent.stationary ? "still" : "unknown"
        }
        if on(.health), HKHealthStore.isHealthDataAvailable() { await addHealth(to: &reading) }
        do {
            try await client.shareSenses(reading)
            lastShared = .now
        } catch {}
    }

    private func recentActivity(seconds: TimeInterval) async -> CMMotionActivity? {
        await withCheckedContinuation { done in
            activity.queryActivityStarting(from: .now.addingTimeInterval(-seconds), to: .now, to: .main) { found, _ in
                done.resume(returning: found?.last)
            }
        }
    }

    // MARK: - Health

    private static let healthReads: Set<HKObjectType> = {
        var types: Set<HKObjectType> = [HKObjectType.workoutType()]
        let quantities: [HKQuantityTypeIdentifier] = [.heartRate, .restingHeartRate, .heartRateVariabilitySDNN, .oxygenSaturation,
                                                      .respiratoryRate, .stepCount, .distanceWalkingRunning, .activeEnergyBurned]
        for id in quantities { if let type = HKQuantityType.quantityType(forIdentifier: id) { types.insert(type) } }
        if let sleep = HKCategoryType.categoryType(forIdentifier: .sleepAnalysis) { types.insert(sleep) }
        return types
    }()

    private func addHealth(to reading: inout [String: Any]) async {
        let bpm = HKUnit.count().unitDivided(by: .minute())
        if let heart = await latest(.heartRate, unit: bpm) { reading["heart"] = ["bpm": heart.value.rounded(), "at": Self.iso(heart.at)] }
        if let resting = await latest(.restingHeartRate, unit: bpm) { reading["restingHeartBpm"] = resting.value.rounded() }
        if let hrv = await latest(.heartRateVariabilitySDNN, unit: .secondUnit(with: .milli)) { reading["heartVariabilityMs"] = hrv.value.rounded() }
        if let oxygen = await latest(.oxygenSaturation, unit: .percent()) {
            reading["oxygenPercent"] = ["value": (oxygen.value * 100).rounded(), "at": Self.iso(oxygen.at)]
        }
        if let breath = await latest(.respiratoryRate, unit: bpm) { reading["respirationPerMinute"] = ["value": breath.value.rounded(), "at": Self.iso(breath.at)] }
        if let steps = await today(.stepCount, unit: .count()) { reading["stepsToday"] = steps.rounded() }
        if let meters = await today(.distanceWalkingRunning, unit: .meter()) { reading["distanceTodayMeters"] = meters.rounded() }
        if let calories = await today(.activeEnergyBurned, unit: .kilocalorie()) { reading["activeCaloriesToday"] = calories.rounded() }
        if let sleep = await sleepLastNight() { reading["sleepLastNightHours"] = (sleep * 10).rounded() / 10 }
        let workouts = await workoutsToday()
        if !workouts.isEmpty { reading["workoutToday"] = workouts }
    }

    private func latest(_ id: HKQuantityTypeIdentifier, unit: HKUnit) async -> (value: Double, at: Date)? {
        guard let type = HKQuantityType.quantityType(forIdentifier: id) else { return nil }
        return await withCheckedContinuation { done in
            let query = HKSampleQuery(sampleType: type, predicate: HKQuery.predicateForSamples(withStart: .now.addingTimeInterval(-86_400), end: .now),
                                      limit: 1, sortDescriptors: [NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)]) { _, samples, _ in
                guard let sample = samples?.first as? HKQuantitySample else { return done.resume(returning: nil) }
                done.resume(returning: (sample.quantity.doubleValue(for: unit), sample.endDate))
            }
            health.execute(query)
        }
    }

    private func today(_ id: HKQuantityTypeIdentifier, unit: HKUnit) async -> Double? {
        guard let type = HKQuantityType.quantityType(forIdentifier: id) else { return nil }
        return await withCheckedContinuation { done in
            let start = Calendar.current.startOfDay(for: .now)
            let query = HKStatisticsQuery(quantityType: type, quantitySamplePredicate: HKQuery.predicateForSamples(withStart: start, end: .now),
                                          options: .cumulativeSum) { _, stats, _ in
                done.resume(returning: stats?.sumQuantity()?.doubleValue(for: unit))
            }
            health.execute(query)
        }
    }

    private func sleepLastNight() async -> Double? {
        guard let type = HKCategoryType.categoryType(forIdentifier: .sleepAnalysis) else { return nil }
        return await withCheckedContinuation { done in
            let query = HKSampleQuery(sampleType: type, predicate: HKQuery.predicateForSamples(withStart: .now.addingTimeInterval(-18 * 3_600), end: .now),
                                      limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, samples, _ in
                let asleep = (samples as? [HKCategorySample] ?? []).filter {
                    $0.value != HKCategoryValueSleepAnalysis.inBed.rawValue && $0.value != HKCategoryValueSleepAnalysis.awake.rawValue
                }
                let seconds = asleep.reduce(0) { $0 + $1.endDate.timeIntervalSince($1.startDate) }
                done.resume(returning: seconds > 0 ? seconds / 3_600 : nil)
            }
            health.execute(query)
        }
    }

    private func workoutsToday() async -> [[String: Any]] {
        await withCheckedContinuation { done in
            let start = Calendar.current.startOfDay(for: .now)
            let query = HKSampleQuery(sampleType: .workoutType(), predicate: HKQuery.predicateForSamples(withStart: start, end: .now),
                                      limit: 20, sortDescriptors: nil) { _, samples, _ in
                let workouts = (samples as? [HKWorkout] ?? []).map { workout -> [String: Any] in
                    var entry: [String: Any] = ["kind": String(describing: workout.workoutActivityType.rawValue),
                                                "minutes": (workout.duration / 60).rounded()]
                    if let energy = workout.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity() {
                        entry["calories"] = energy.doubleValue(for: .kilocalorie()).rounded()
                    }
                    return entry
                }
                done.resume(returning: workouts)
            }
            health.execute(query)
        }
    }

    // MARK: - Location

    private func currentLocation() async -> CLLocation? {
        let status = locations.authorizationStatus
        guard status == .authorizedWhenInUse || status == .authorizedAlways else { return nil }
        located?.resume(returning: nil)
        return await withCheckedContinuation { done in
            located = done
            locations.desiredAccuracy = kCLLocationAccuracyHundredMeters
            locations.requestLocation()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let last = locations.last
        Task { @MainActor in self.located?.resume(returning: last); self.located = nil }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.located?.resume(returning: nil); self.located = nil }
    }

    private static func iso(_ date: Date) -> String { ISO8601DateFormatter().string(from: date) }
}

struct SensesSettingsView: View {
    @ObservedObject private var senses = PhoneSenses.shared
    @State private var values: [SenseSwitch: Bool] = [:]

    var body: some View {
        Form {
            Section {
                ForEach(SenseSwitch.allCases) { sense in
                    Toggle(isOn: Binding(get: { values[sense] ?? senses.on(sense) }, set: { value in
                        values[sense] = value
                        Task { await senses.set(sense, value) }
                    })) {
                        Label(title(sense), systemImage: icon(sense))
                    }
                }
            } footer: {
                Text("Your agents see only what you turn on here, and it goes only to your own computer. It is not a medical device: in an emergency call 911.")
            }
            if let last = senses.lastShared {
                Section { Text("Last shared \(last.formatted(date: .omitted, time: .shortened))").foregroundStyle(.secondary) }
            }
        }
        .navigationTitle("Senses")
    }

    private func title(_ sense: SenseSwitch) -> LocalizedStringKey {
        switch sense {
        case .location: "Location"
        case .motion: "Motion and activity"
        case .health: "Health: heart, oxygen, breathing, sleep and exercise"
        }
    }

    private func icon(_ sense: SenseSwitch) -> String {
        switch sense {
        case .location: "location.fill"
        case .motion: "figure.walk"
        case .health: "heart.fill"
        }
    }
}
