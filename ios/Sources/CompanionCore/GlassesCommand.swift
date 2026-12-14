import Foundation

public enum GlassesCommand: Equatable {
    case wake, photo, video, stopVideo, audio, stopAudio, battery, locate, message(String)

    case media, version, clock, wakeStatus, wakeOn, wakeOff, wearStatus, wearOn, wearOff, volume, videoInfo, audioInfo

    private static func matches(_ words: String, _ cues: [String]) -> Bool {
        let key = words.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "es"))
            .split { $0.isWhitespace || $0.isPunctuation }.joined(separator: " ")
        return cues.contains { key == $0 || key.hasPrefix($0 + " ") }
    }

    public static func asksForRecognition(_ words: String) -> Bool {
        matches(words, ["quien es esta persona", "quienes son estas personas", "reconoce a", "reconoce esta persona", "compara con mis personas guardadas"])
    }

    public static func needsImage(_ words: String) -> Bool {
        asksForRecognition(words) || matches(words, [
            "mira", "mirame", "que ves", "que estas viendo", "que hay delante", "fijate en", "vuelve a mirar", "que estoy viendo", "que veo", "que es esto",
            "lee esto", "lee el", "lee la", "traduce esto", "traduce el letrero", "que dice", "esta foto",
            "con las gafas", "con los lentes", "toma una foto", "saca una foto", "analiza lo que veo",
            "que tengo delante", "identifica esto", "describe esto", "observa esto", "dime que ves"
        ])
    }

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
        case "volumen": return .volume
        case "ajustes de video": return .videoInfo
        case "ajustes de audio": return .audioInfo
        default: return .message(words)
        }
    }
}
