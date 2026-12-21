import UIKit
import os
import CompanionCore

private let log = Logger(subsystem: "com.unelora.mobile.companion", category: "push")

/// Asks iOS for this install's APNs token and hands it to whoever registers it with the computer. The token alone
/// shows nothing: alerts appear only once the person allowed notifications.
@MainActor
final class PushRegistrar {
    static let shared = PushRegistrar()

    private(set) var token: String?
    let environment = PhonePushEnvironment(
        provisioningProfile: Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision").flatMap { try? Data(contentsOf: $0) }
    )
    /// Called on the main actor each time iOS hands over a token, which can change after a restore or reinstall.
    var onToken: ((String) -> Void)?

    func start() {
        UIApplication.shared.registerForRemoteNotifications()
    }

    func received(_ deviceToken: Data) {
        let hex = PhonePushToken.hex(deviceToken)
        guard hex != token else { return }
        token = hex
        onToken?(hex)
    }

    func failed(_ error: Error) {
        log.error("APNs registration failed: \(error.localizedDescription, privacy: .public)")
    }
}

final class CompanionAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        _ = NotificationCoordinator.shared
        PushRegistrar.shared.start()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushRegistrar.shared.received(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PushRegistrar.shared.failed(error)
    }
}
