import Foundation

public enum GlassesCommand: Equatable {
    case wake, photo, video, stopVideo, audio, stopAudio, battery, locate, message(String)

    case media, version, clock, wakeStatus, wakeOn, wakeOff, wearStatus, wearOn, wearOff, volume, videoInfo, audioInfo
    case download, volumeUp, volumeDown, restart

    private static func plain(_ words: String) -> String {
        words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "es"))
            .split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
    }

    private static func starts(_ key: String, _ cues: [String]) -> Bool {
        cues.contains { key == $0 || key.hasPrefix($0 + " ") }
    }

    private static let openers = ["oye", "y", "a ver", "por favor", "dime", "une", "unelora"]
    private static let recognitionCues = [
        "quien es esta persona", "quienes son estas personas", "reconoce a", "reconoce esta persona", "compara con mis personas guardadas",
    ]
    private static let exactCues = ["mira", "mirame", "que dice"]
    private static let openingCues = [
        "mira esto", "mira eso", "mira aqui", "mira este", "mira esta", "mira ese", "mira esa", "mira lo que", "mira y",
        "que ves", "que veo", "que estas viendo", "que estoy viendo", "que hay delante", "fijate en", "vuelve a mirar", "esta foto",
        "con las gafas", "con los lentes", "toma una foto", "tomame una foto", "saca una foto", "analiza lo que veo",
        "que dice ahi", "que dice aqui", "que dice este", "que dice esta", "que dice ese", "que dice esa", "que dice esto",
        "lee este", "lee esta", "lee ese", "lee esa", "traduce este", "traduce esta", "traduce ese", "traduce esa",
    ]
    private static let pointingCues = [
        "que es esto", "esto que es", "tengo delante", "tengo enfrente", "cuanto cuesta esto", "cuanto vale esto",
        "lee esto", "leeme esto", "leer esto", "leerme esto", "traduce esto", "traduceme esto", "traducir esto",
        "identifica esto", "describe esto", "observa esto", "escanea esto",
    ]
    private static let readingCues = ["lee", "leeme", "traduce", "traduceme", "que dice", "mira", "escanea", "escaneame"]
    private static let visibleThings = [
        "letrero", "cartel", "etiqueta", "menu", "pantalla", "placa", "texto", "papel", "caja", "pagina", "libro",
        "codigo", "qr",
    ]

    public static func asksForRecognition(_ words: String) -> Bool { starts(plain(words), recognitionCues) }

    /// Whether the words point at something in front of the person, so the answer needs a picture.
    public static func needsImage(_ words: String) -> Bool {
        var key = plain(words)
        while let opener = openers.first(where: { key.hasPrefix($0 + " ") }) { key = String(key.dropFirst(opener.count + 1)) }
        if key.hasPrefix("no ") { return false }
        if starts(key, recognitionCues) || exactCues.contains(key) || starts(key, openingCues) { return true }
        if pointingCues.contains(where: { " \(key) ".contains(" \($0) ") }) { return true }
        return readingCues.contains { cue in
            visibleThings.contains { starts(key, ["\(cue) el \($0)", "\(cue) la \($0)", "\(cue) este \($0)", "\(cue) esta \($0)"]) }
        }
    }

    private static let downloads: Set<String> = {
        let verbs = ["baja", "bajame", "descarga", "descargame", "pasa", "pasame"]
        let files = ["las fotos", "los videos", "los audios", "los archivos", "las fotos y videos", "las fotos y los videos"]
        let places = ["", " al telefono", " al iphone", " de los lentes", " de las gafas", " de los lentes al telefono", " de las gafas al telefono"]
        return Set(verbs.flatMap { verb in files.flatMap { file in places.map { "\(verb) \(file)\($0)" } } })
    }()

    private static func asksToDownload(_ key: String) -> Bool { downloads.contains(key) }

    public static func parse(_ input: String, armed: Bool = false) -> Self? {
        let separators = CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters)
        var words = input.trimmingCharacters(in: separators)
        guard !words.isEmpty else { return nil }
        let first = words.prefix { !$0.isWhitespace && !$0.isPunctuation }
        let token = first.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "es"))
        if ["une", "unelora"].contains(token) {
            words = String(words.dropFirst(first.count)).trimmingCharacters(in: separators)
            if words.isEmpty { return .wake }
        } else if !armed { return nil }
        let key = words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "es"))
            .split { $0.isPunctuation || $0.isWhitespace }.joined(separator: " ")
        switch key {
        case "foto", "toma foto", "toma una foto", "saca una foto", "haz una foto": return .photo
        case "graba", "grabar", "graba video", "empieza a grabar", "inicia video": return .video
        case "para", "detente", "para de grabar", "deja de grabar", "deten video", "deten la grabacion", "para el video", "deten el video": return .stopVideo
        case "graba audio", "grabar audio", "inicia audio": return .audio
        case "para audio", "deten el audio", "deten audio", "para de grabar audio": return .stopAudio
        case "bateria", "cuanta bateria queda", "estado de las gafas": return .battery
        case "busca mis lentes", "encuentra mis gafas": return .locate
        case "archivos", "cuantas fotos tengo", "cuenta los archivos": return .media
        case "version", "version de los lentes": return .version
        case "sincroniza la hora": return .clock
        case "estado de voz": return .wakeStatus
        case "activa la voz de los lentes": return .wakeOn
        case "desactiva la voz de los lentes": return .wakeOff
        case "estado de deteccion de uso": return .wearStatus
        case "activa la deteccion de uso": return .wearOn
        case "desactiva la deteccion de uso": return .wearOff
        case "volumen", "cuanto volumen hay": return .volume
        case "sube el volumen", "sube volumen", "mas alto", "habla mas alto": return .volumeUp
        case "baja el volumen", "baja volumen", "mas bajo", "habla mas bajo": return .volumeDown
        case "reinicia los lentes", "reinicia las gafas": return .restart
        case "ajustes de video": return .videoInfo
        case "ajustes de audio": return .audioInfo
        case _ where asksToDownload(key): return .download
        default: return .message(words)
        }
    }
}
