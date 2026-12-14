import XCTest
@testable import CompanionCore

final class GlassesCommandTests: XCTestCase {
    func testCamera() {
        XCTAssertEqual(GlassesCommand.parse("Une foto"), .photo)
        XCTAssertEqual(GlassesCommand.parse("¡Une, graba!"), .video)
        XCTAssertEqual(GlassesCommand.parse("Une, para de grabar."), .stopVideo)
        XCTAssertEqual(GlassesCommand.parse("Une, graba audio"), .audio)
        XCTAssertEqual(GlassesCommand.parse("Une detén el audio"), .stopAudio)
        XCTAssertEqual(GlassesCommand.parse("Une batería"), .battery)
        XCTAssertEqual(GlassesCommand.parse("Unelora, mira esto"), .message("mira esto"))
    }

    func testVisualRequests() {
        XCTAssertTrue(GlassesCommand.needsImage("¡Mira esto y dime cuánto cuesta!"))
        XCTAssertTrue(GlassesCommand.needsImage("Vuelve a mirar"))
        XCTAssertTrue(GlassesCommand.needsImage("¿Qué ves?"))
        XCTAssertFalse(GlassesCommand.needsImage("No tomes una foto"))
        XCTAssertFalse(GlassesCommand.needsImage("¿Cómo funciona un carro?"))
        XCTAssertFalse(GlassesCommand.asksForRecognition("Mira esto"))
        XCTAssertTrue(GlassesCommand.asksForRecognition("¿Quién es esta persona?"))
    }

    func testActivation() {
        XCTAssertNil(GlassesCommand.parse("graba"))
        XCTAssertNil(GlassesCommand.parse("U graba"))
        XCTAssertNil(GlassesCommand.parse("una foto"))
        XCTAssertNil(GlassesCommand.parse("¿Usted graba?"))
        XCTAssertEqual(GlassesCommand.parse("Une"), .wake)
        XCTAssertEqual(GlassesCommand.parse("foto", armed: true), .photo)
        XCTAssertEqual(GlassesCommand.parse("Une no grabes"), .message("no grabes"))
        XCTAssertEqual(GlassesCommand.parse("Une cómo se graba"), .message("cómo se graba"))
    }
}
