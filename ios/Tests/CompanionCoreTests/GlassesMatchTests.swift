import XCTest
@testable import CompanionCore

final class GlassesMatchTests: XCTestCase {
    func testEitherSDKServiceMarksGlassesWhateverTheName() {
        XCTAssertTrue(GlassesMatch.isGlasses(name: nil, services: ["7905fff0-b5ce-4e99-a40f-4b1e122d00d0"]))
        XCTAssertTrue(GlassesMatch.isGlasses(name: "Zz", services: ["6E40FFF0-B5A3-F393-E0A9-E50E24DCCA9E"]))
        XCTAssertTrue(GlassesMatch.isGlasses(name: "Zz", services: ["DE5BF728-D711-4E47-AF26-65E3012A5DC7"]))
    }

    func testKnownNamesMatchInAnyCase() {
        for name in ["DM-01_3DA1", "Unelora 3F", "UNELORA", "o_glass", "M01_A1B2", "HeyCyan-12", "Mis lentes"] {
            XCTAssertTrue(GlassesMatch.isGlasses(name: name, services: []), name)
        }
    }

    func testOtherDevicesAreLeftAlone() {
        for name in ["NanoRec", "DMX Light", "AirPods Pro", "Apple Watch", "JBL Flip 5", ""] {
            XCTAssertFalse(GlassesMatch.isGlasses(name: name, services: ["180D"]), name)
        }
        XCTAssertFalse(GlassesMatch.isGlasses(name: nil, services: []))
    }

    func testNearbySummaryListsStrongestFirst() {
        XCTAssertEqual(GlassesMatch.nearbySummary(["TV": -80, "Lentes X": -40, "Reloj": -60], limit: 2), "Lentes X, Reloj")
    }
}
