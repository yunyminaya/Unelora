package com.unelora.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.decodeFromJsonElement
import java.net.URI
import java.net.URLDecoder
import java.util.Base64

/**
 * Security invariant: a device token or pairing credential only ever travels over HTTPS or inside a tailnet
 * (a MagicDNS `*.ts.net` name). Cleartext home-network routes, which the iOS app allows after an explicit
 * choice, are refused outright here.
 */
object RoutePolicy {
    fun allows(url: String): Boolean {
        val uri = runCatching { URI(url) }.getOrNull() ?: return false
        val host = uri.host?.lowercase()?.trimEnd('.') ?: return false
        if (uri.userInfo != null || host.isEmpty()) return false
        return when (uri.scheme?.lowercase()) {
            "https" -> true
            "http" -> host.endsWith(".ts.net")
            else -> false
        }
    }

    const val REFUSAL = "Esta app solo se conecta por HTTPS o por Tailscale (una dirección .ts.net), para que tu clave nunca viaje sin cifrar."

    fun refusalReason(url: String): String? = if (allows(url)) null else REFUSAL
}

@Serializable
data class Endpoint(val url: String, val kind: String = "hosted", val priority: Int = 0)

enum class PairingKind { CompanionCredential, ServerCode }

data class PairingInvite(
    val name: String?,
    /** Base URLs to try, best first, every one allowed by [RoutePolicy]. */
    val routes: List<String>,
    val credential: String,
    val kind: PairingKind,
    /** Routes the invite named that [RoutePolicy] refused; shown so a failure can say why. */
    val refused: List<String> = emptyList(),
) {
    companion object {
        private const val SERVER_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
        private val PAIR_TOKEN = Regex("^omb_pair_[A-Za-z0-9_-]{43}$")
        private val SIX_DIGITS = Regex("^[0-9]{6}$")
        private val B64U = Regex("^[A-Za-z0-9_-]+$")

        fun parse(text: String): PairingInvite? {
            val uri = runCatching { URI(text.trim()) }.getOrNull() ?: return null
            return when (uri.scheme?.lowercase()) {
                "unelora" -> parseAppLink(uri)
                "https", "http" -> parseServerLink(uri)
                else -> null
            }
        }

        /** A typed address and code, for when there is no QR to scan. */
        fun manual(address: String, code: String): PairingInvite? {
            val trimmed = address.trim().trimEnd('/')
            if (trimmed.isEmpty()) return null
            val base = if ("://" in trimmed) trimmed else "https://$trimmed"
            val serverCode = normalizedServerCode(code)
            val credential = serverCode ?: code.trim().takeIf { SIX_DIGITS.matches(it) } ?: return null
            val kind = if (serverCode != null) PairingKind.ServerCode else PairingKind.CompanionCredential
            return if (RoutePolicy.allows(base)) PairingInvite(null, listOf(base), credential, kind)
            else PairingInvite(null, emptyList(), credential, kind, refused = listOf(base))
        }

        fun normalizePairingCode(raw: String): String =
            raw.uppercase().filter { it.isLetterOrDigit() && it.code < 128 }.map { if (it == '0') 'O' else if (it == '1') 'I' else it }.joinToString("")

        fun normalizedServerCode(raw: String): String? =
            normalizePairingCode(raw).takeIf { code -> code.length == 12 && code.all { it in SERVER_CODE_ALPHABET } }

        private fun parseServerLink(uri: URI): PairingInvite? {
            val path = uri.rawPath ?: return null
            if (!path.endsWith("/pair") || uri.rawQuery != null) return null
            val fragment = uri.rawFragment ?: return null
            val values = mutableMapOf<String, String>()
            for (pair in fragment.split("&")) {
                val parts = pair.split("=", limit = 2)
                if (parts.size != 2 || values.containsKey(parts[0])) return null
                values[parts[0]] = decode(parts[1]) ?: return null
            }
            val code = values["code"]?.let(::normalizedServerCode) ?: return null
            val port = if (uri.port == -1) "" else ":${uri.port}"
            val base = "${uri.scheme.lowercase()}://${uri.host}$port${path.removeSuffix("/pair")}"
            return if (RoutePolicy.allows(base)) PairingInvite(null, listOf(base), code, PairingKind.ServerCode)
            else PairingInvite(null, emptyList(), code, PairingKind.ServerCode, refused = listOf(base))
        }

        private fun parseAppLink(uri: URI): PairingInvite? {
            if (uri.host?.lowercase() != "pair" && uri.rawSchemeSpecificPart?.startsWith("//pair") != true) return null
            val values = mutableMapOf<String, String>()
            for (item in (uri.rawQuery ?: return null).split("&")) {
                if (item.isEmpty()) continue
                val parts = item.split("=", limit = 2)
                val name = decode(parts[0]) ?: return null
                val value = decode(parts.getOrElse(1) { "" }) ?: return null
                if (values.containsKey(name)) return null
                values[name] = value
            }
            val credential = values["token"]?.let { token -> token.takeIf { PAIR_TOKEN.matches(it) } ?: return null }
                ?: values["code"]?.takeIf { SIX_DIGITS.matches(it) } ?: return null
            val address = values["address"] ?: return null
            val port = values["port"]?.toIntOrNull()

            val candidates = mutableListOf<String>()
            values["endpoints"]?.let { encoded -> candidates += decodeEndpoints(encoded) ?: return null }
            candidates += originFor(address, port)
            values["hosts"]?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() && it.length <= 253 }?.take(8)
                ?.forEach { candidates += originFor(it, port) }

            val unique = candidates.distinct()
            val name = values["name"]?.trim()?.filter { !it.isISOControl() }?.take(80)?.takeIf { it.isNotEmpty() }
            return PairingInvite(
                name = name,
                routes = unique.filter(RoutePolicy::allows),
                credential = credential,
                kind = PairingKind.CompanionCredential,
                refused = unique.filterNot(RoutePolicy::allows),
            )
        }

        private fun originFor(address: String, port: Int?): String {
            if (address.startsWith("http://", true) || address.startsWith("https://", true)) return address.trimEnd('/')
            val host = if (':' in address && !address.startsWith("[")) "[$address]" else address
            return "http://$host:${port ?: 8810}"
        }

        private fun decodeEndpoints(encoded: String): List<String>? {
            if (encoded.isEmpty() || encoded.length > 8192 || !B64U.matches(encoded)) return null
            val bytes = runCatching { Base64.getUrlDecoder().decode(encoded) }.getOrNull() ?: return null
            val list = runCatching {
                WireJson.decodeFromJsonElement<List<Endpoint>>(WireJson.parseToJsonElement(String(bytes)))
            }.getOrNull() ?: return null
            if (list.isEmpty() || list.size > 8) return null
            return list.withIndex().sortedWith(compareBy({ it.value.priority }, { it.index })).map { it.value.url.trimEnd('/') }
        }

        /** Older desktops wrote a space as "+"; every builder writes a real "+" as %2B, so "+" is a space. */
        private fun decode(raw: String): String? = runCatching { URLDecoder.decode(raw, "UTF-8") }.getOrNull()
    }
}
