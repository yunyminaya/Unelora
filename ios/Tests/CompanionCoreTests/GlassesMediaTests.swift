import XCTest
@testable import CompanionCore

final class GlassesMediaTests: XCTestCase {
    func testReadsOneFilePerLine() {
        let files = GlassesMedia.files(manifest: "20261215_0900.jpg\r\nclip.MP4\n\nnota.opus\nmedia.config\n20261215_0900.jpg\n")
        XCTAssertEqual(files.map(\.name), ["20261215_0900.jpg", "clip.MP4", "nota.opus"])
        XCTAssertEqual(files.map(\.kind), [.photo, .video, .audio])
    }

    func testReadsNamesInsideOtherFormats() {
        let files = GlassesMedia.files(manifest: #"{"files":[{"name":"a.jpg","size":12},{"name":"http://192.168.43.1/files/b.mp4"}]}"#)
        XCTAssertEqual(files.map(\.name), ["a.jpg", "b.mp4"])
    }

    func testNeverLeavesTheFilesFolder() {
        XCTAssertEqual(GlassesMedia.files(manifest: "../../etc/a.jpg\n..jpg\n.jpg").map(\.name), ["a.jpg"])
    }

    func testOnlyPrivateAddresses() {
        XCTAssertEqual(GlassesMedia.url(host: "192.168.43.1", file: "a b.jpg")?.absoluteString, "http://192.168.43.1/files/a%20b.jpg")
        XCTAssertNotNil(GlassesMedia.url(host: "172.20.10.1", file: "a.jpg"))
        for host in ["8.8.8.8", "172.40.0.1", "192.168.1", "evil.com", "192.168.1.1@evil.com", "0.0.0.0", ""] {
            XCTAssertNil(GlassesMedia.url(host: host, file: "a.jpg"), host)
        }
    }

    func testDeletesOnlyWhenNothingNewIsOnTheGlasses() {
        XCTAssertTrue(GlassesMedia.safeToDelete(copied: 5, onGlasses: 5))
        XCTAssertFalse(GlassesMedia.safeToDelete(copied: 5, onGlasses: 6))
        XCTAssertFalse(GlassesMedia.safeToDelete(copied: 0, onGlasses: 0))
    }

    func testForgetsNamesNoLongerOnTheGlasses() {
        let files = GlassesMedia.files(manifest: "a.jpg\nb.jpg")
        XCTAssertEqual(GlassesMedia.stillThere(["a.jpg", "old.jpg"], in: files), ["a.jpg"])
    }
}
