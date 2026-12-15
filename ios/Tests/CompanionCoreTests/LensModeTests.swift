import XCTest
@testable import CompanionCore

final class LensModeTests: XCTestCase {
    func testChangesByVoice() {
        XCTAssertEqual(LensMode.requested("Modo mecánico"), .mechanic)
        XCTAssertEqual(LensMode.requested("pon el modo electricista."), .electrician)
        XCTAssertEqual(LensMode.requested("Une, activa el modo inventario"), .inventory)
        XCTAssertEqual(LensMode.requested("modo normal"), .general)
    }

    func testOrdinaryTalkIsNotAModeChange() {
        for words in ["modo avión", "qué modo mecánico tiene el carro", "modo traductor", "el mecánico llamó", "modo"] {
            XCTAssertNil(LensMode.requested(words), words)
        }
    }

    func testOnlyTheGeneralModeAddsNothing() {
        XCTAssertNil(LensMode.general.hint)
        for mode in LensMode.allCases where mode != .general { XCTAssertNotNil(mode.hint, mode.rawValue) }
    }

    func testCodesAreQuotedAsData() {
        XCTAssertNil(LensMode.codesNote([]))
        let note = LensMode.codesNote(["https://unelora.com", "https://unelora.com", " ", "7501031311309"])
        XCTAssertEqual(note?.components(separatedBy: "https://unelora.com").count, 2)
        XCTAssertTrue(note?.contains("7501031311309") == true)
        XCTAssertLessThan(LensMode.codesNote([String(repeating: "x", count: 9_000)])?.count ?? 0, 1_500)
    }
}
