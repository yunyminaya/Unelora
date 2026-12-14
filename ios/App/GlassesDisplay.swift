import SwiftUI
import UIKit

@MainActor
final class GlassesDisplay: ObservableObject {
    static let shared = GlassesDisplay()
    @Published var showReplies = false {
        didSet { if !showReplies { clear() } }
    }
    @Published private(set) var text = ""
    @Published private(set) var connected = false
    private var reset: Task<Void, Never>?

    func setConnected(_ value: Bool) {
        connected = value
        showReplies = false
    }

    func show(_ value: String) async {
        guard connected, showReplies else { return }
        clear()
        text = String(value.prefix(280))
        reset = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(12)) } catch { return }
            self?.text = ""
        }
    }

    func stop() async { clear() }

    private func clear() {
        reset?.cancel()
        reset = nil
        text = ""
    }
}

private struct LensMenu: View {
    @ObservedObject var display = GlassesDisplay.shared

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VStack(spacing: 12) {
                Label("Unelora", systemImage: "eyeglasses").font(.title.bold())
                if display.text.isEmpty {
                    Text("Une, foto   ·   Une, graba")
                    Text("Une, mira esto   ·   Une, batería")
                    Text("Une, modo traductor")
                } else {
                    Text(display.text)
                }
            }
            .foregroundStyle(.white)
            .font(.title2)
            .minimumScaleFactor(0.55)
            .multilineTextAlignment(.center)
            .padding()
        }
    }
}

final class LensScreenDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let screen = scene as? UIWindowScene, session.role == .windowExternalDisplayNonInteractive else { return }
        let output = UIWindow(windowScene: screen)
        output.rootViewController = UIHostingController(rootView: LensMenu())
        window = output
        GlassesDisplay.shared.setConnected(true)
        output.isHidden = false
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        GlassesDisplay.shared.setConnected(false)
        window = nil
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        GlassesDisplay.shared.showReplies = false
    }
}
