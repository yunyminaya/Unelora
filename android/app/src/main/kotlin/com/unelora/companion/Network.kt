package com.unelora.companion

import com.unelora.companion.core.CompanionClient
import okhttp3.OkHttpClient

/**
 * The one HTTP client the app dials with. The emulator tests swap in one that also trusts the certificate made for
 * their test server; the app itself never changes it, so it always uses the platform's trusted certificates.
 */
object Network {
    @Volatile
    var http: OkHttpClient = CompanionClient.defaultHttp
}
