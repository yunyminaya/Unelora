// The camera during a free call: the agent sees what you show it. Each thing you say goes with
// what the camera sees at that moment, so "how do I do this?" is answered about the thing in front of you.
import AVFoundation
import CompanionCore
import CoreImage
import SwiftUI
import UIKit

final class FreeCallCamera: NSObject, ObservableObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    @Published private(set) var running = false
    @Published private(set) var denied = false
    let capture = AVCaptureSession()
    private let queue = DispatchQueue(label: "free-call.camera")
    private let output = AVCaptureVideoDataOutput()
    private let context = CIContext()
    private var latest: CIImage?
    private var position: AVCaptureDevice.Position = .back

    @MainActor
    func start() async {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .video) else { denied = true; return }
        default:
            denied = true
            return
        }
        denied = false
        let position = self.position
        let ok = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            queue.async {
                // The call's own audio session carries the voice; the camera must not reconfigure it.
                self.capture.automaticallyConfiguresApplicationAudioSession = false
                done.resume(returning: self.configure(position))
            }
        }
        running = ok
    }

    @MainActor
    func stop() {
        running = false
        queue.async {
            self.capture.stopRunning()
            self.latest = nil
        }
    }

    @MainActor
    func flip() {
        position = position == .back ? .front : .back
        let position = self.position
        queue.async { _ = self.configure(position) }
    }

    private func configure(_ position: AVCaptureDevice.Position) -> Bool {
        // AVFoundation throws if startRunning is called before commitConfiguration.
        guard reconfigure(position) else { return false }
        if !capture.isRunning { capture.startRunning() }
        return true
    }

    private func reconfigure(_ position: AVCaptureDevice.Position) -> Bool {
        capture.beginConfiguration()
        defer { capture.commitConfiguration() }
        capture.sessionPreset = .high
        capture.inputs.forEach { capture.removeInput($0) }
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: position),
              let input = try? AVCaptureDeviceInput(device: device), capture.canAddInput(input) else { return false }
        capture.addInput(input)
        if !capture.outputs.contains(output), capture.canAddOutput(output) {
            output.alwaysDiscardsLateVideoFrames = true
            output.setSampleBufferDelegate(self, queue: queue)
            capture.addOutput(output)
        }
        if let connection = output.connection(with: .video) {
            if #available(iOS 17.0, *) {
                if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
            } else if connection.isVideoOrientationSupported {
                connection.videoOrientation = .portrait
            }
            if connection.isVideoMirroringSupported {
                // Setting isVideoMirrored while the connection adjusts it itself throws.
                connection.automaticallyAdjustsVideoMirroring = false
                connection.isVideoMirrored = position == .front
            }
        }
        return true
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        latest = CIImage(cvPixelBuffer: pixels)
    }

    /// What the camera sees now, as a JPEG small enough to send with each turn.
    func snapshot() async -> PendingMessageAttachment? {
        await withCheckedContinuation { done in
            queue.async {
                guard let image = self.latest else { return done.resume(returning: nil) }
                let longest = max(image.extent.width, image.extent.height)
                let scale = min(1, 1_280 / longest)
                let scaled = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
                guard let space = CGColorSpace(name: CGColorSpace.sRGB),
                      let jpeg = self.context.jpegRepresentation(of: scaled, colorSpace: space,
                                                                 options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.7])
                else { return done.resume(returning: nil) }
                done.resume(returning: PendingMessageAttachment(data: jpeg, name: "camera.jpg", mime: "image/jpeg", kind: .image))
            }
        }
    }
}

struct FreeCallCameraPreview: UIViewRepresentable {
    let capture: AVCaptureSession

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.preview.session = capture
        view.preview.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {}

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }
}
