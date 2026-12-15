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

    func testNaturalVisualRequests() {
        for words in [
            "Dime qué es esto", "Oye, ¿qué es esto?", "¿Y esto qué es?", "Léeme esto", "¿Me puedes leer esto?",
            "¿Puedes ver lo que tengo delante?", "¿Cuánto cuesta esto?", "¿Qué dice ahí?", "¿Qué dice?",
            "Por favor, dime qué ves", "Mira", "Mira y dime qué es", "Lee el letrero", "¿Qué dice la etiqueta?",
            "Traduce este menú", "Tómame una foto y dime qué es", "Con los lentes, dime el color",
        ] { XCTAssertTrue(GlassesCommand.needsImage(words), words) }
    }

    func testOrdinaryTalkTakesNoPhoto() {
        for words in [
            "Mira, mañana tengo una cita", "¿Qué dice el correo de Juan?", "Lee el correo de Juan", "Lee la última factura que llegó",
            "No mires esto", "No leas esto", "¿Cuánto cuesta el envío?", "Admira esto", "Oye, llama a Cristina",
        ] { XCTAssertFalse(GlassesCommand.needsImage(words), words) }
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

    func testFilesVolumeAndRestart() {
        let expected: [(String, GlassesCommand)] = [
            ("Une, baja las fotos", .download), ("Unelora, pasa los videos al teléfono", .download),
            ("Une, descarga los archivos", .download), ("Une, sube el volumen", .volumeUp), ("Une, más alto", .volumeUp),
            ("Une, baja el volumen", .volumeDown), ("Une, más bajo", .volumeDown), ("Une, reinicia los lentes", .restart),
        ]
        for (words, command) in expected { XCTAssertEqual(GlassesCommand.parse(words), command, words) }
        XCTAssertEqual(GlassesCommand.parse("Une, baja las fotos de la boda a la Mac"), .message("baja las fotos de la boda a la Mac"))
        XCTAssertEqual(GlassesCommand.parse("Une, reinicia"), .message("reinicia"))
    }

    func testCodesNeedAPicture() {
        for words in ["escanea este código", "escanea el código de barras", "lee el código", "qué dice el QR", "lee este código QR"] {
            XCTAssertTrue(GlassesCommand.needsImage(words), words)
        }
        XCTAssertFalse(GlassesCommand.needsImage("mándame el código por correo"))
    }
}
