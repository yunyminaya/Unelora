// The chat's call button: talk to the agent instead of typing, inside the
// same chat. What you say goes in as your message and the answer shows in
// the transcript as usual, read aloud by this device's own voice. Listening
// is Apple's recognizer here; nothing is paid to anyone. The engine is
// Walkie's hands-free mode; this is only the thin bar the chat shows.
import CompanionCore
import MediaPlayer
import SwiftUI

struct FreeCallBar: View {
    @ObservedObject var call: WalkieController
    let botName: String
    let muted: Bool
    var cameraOn = false
    var onCamera: (() -> Void)?
    let onMute: () -> Void
    let onHangUp: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "phone.fill")
                .foregroundStyle(.green)
            Text(statusLine)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .accessibilityIdentifier("free-call-status")
            Spacer(minLength: 4)
            if let onCamera {
                Button(action: onCamera) {
                    Image(systemName: cameraOn ? "video.fill" : "video.slash.fill")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(width: 38, height: 38)
                        .background(Circle().fill(cameraOn ? Color.green.opacity(0.3) : Color.secondary.opacity(0.2)))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(cameraOn ? "Turn camera off" : "Show the camera")
                .accessibilityIdentifier("free-call-camera")
            }
            Button(action: onMute) {
                Image(systemName: muted ? "mic.slash.fill" : "mic.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .frame(width: 38, height: 38)
                    .background(Circle().fill(Color.secondary.opacity(0.2)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(muted ? "Unmute" : "Mute")
            Button(action: onHangUp) {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 38, height: 38)
                    .background(Circle().fill(Color.red))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Hang up")
            .accessibilityIdentifier("free-call-hang-up")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .glassCapsule()
        .padding(.horizontal, 12)
    }

    private var statusLine: String { FreeCallBar.status(call: call, botName: botName, muted: muted) }

    static func status(call: WalkieController, botName: String, muted: Bool) -> String {
        if muted { return String(localized: "Muted") }
        switch call.phase {
        case .listening: return String(localized: "Listening…")
        case .transcribing, .sending, .review: return String(localized: "Sending…")
        case .waiting: return String(localized: "\(botName) is thinking…")
        case .speaking: return String(localized: "\(botName) is talking")
        case .idle: return call.note ?? String(localized: "Connecting…")
        }
    }
}

/// The free call on the lock screen and in Control Center, the way a call or a song shows there: the agent's face,
/// its name, what it is doing and how long you have talked. Play and pause mute and unmute you.
@MainActor
final class FreeCallNowPlaying {
    private static let pictured: Set = ["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral", "silver", "chrome"]
    private var info: [String: Any] = [:]
    private var started = Date()

    func start(botName: String, color: String, onMute: @escaping (Bool) -> Void) {
        started = Date()
        let face = UIImage(named: "robot-face-\(Self.pictured.contains(color) ? color : "silver")")
        info = [
            MPMediaItemPropertyTitle: String(localized: "Call with \(botName)"),
            MPMediaItemPropertyArtist: "Unelora",
            MPNowPlayingInfoPropertyIsLiveStream: true,
            MPNowPlayingInfoPropertyPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: 0.0,
        ]
        if let face {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: face.size) { _ in face }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        let commands = MPRemoteCommandCenter.shared()
        commands.pauseCommand.isEnabled = true
        commands.playCommand.isEnabled = true
        commands.togglePlayPauseCommand.isEnabled = true
        commands.pauseCommand.addTarget { _ in onMute(true); return .success }
        commands.playCommand.addTarget { _ in onMute(false); return .success }
        commands.togglePlayPauseCommand.addTarget { [weak self] _ in
            onMute((self?.info[MPNowPlayingInfoPropertyPlaybackRate] as? Double ?? 1) > 0)
            return .success
        }
    }

    func update(status: String, muted: Bool) {
        guard !info.isEmpty else { return }
        info[MPMediaItemPropertyArtist] = status
        info[MPNowPlayingInfoPropertyPlaybackRate] = muted ? 0.0 : 1.0
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = Date().timeIntervalSince(started)
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = muted ? .paused : .playing
    }

    func stop() {
        info = [:]
        let commands = MPRemoteCommandCenter.shared()
        for command in [commands.pauseCommand, commands.playCommand, commands.togglePlayPauseCommand] {
            command.removeTarget(nil)
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
    }
}
