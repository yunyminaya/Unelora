package com.unelora.companion

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.unelora.companion.core.Connection
import com.unelora.companion.core.WireJson
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Keeps the paired computer and its bearer token. The token is sealed with an AES-GCM key that lives in the
 * Android Keystore and never leaves it, so a copied preferences file is useless on its own.
 */
class Vault(context: Context) {
    private val prefs = context.getSharedPreferences("unelora.vault", Context.MODE_PRIVATE)

    fun connection(): Connection? = prefs.getString(CONNECTION, null)?.let {
        runCatching { WireJson.decodeFromString(Connection.serializer(), it) }.getOrNull()
    }

    fun token(): String? {
        val sealed = prefs.getString(TOKEN, null) ?: return null
        val (iv, data) = sealed.split(':').takeIf { it.size == 2 }?.map { Base64.decode(it, Base64.NO_WRAP) } ?: return null
        return runCatching {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
            cipher.doFinal(data).decodeToString()
        }.getOrNull()
    }

    fun save(connection: Connection, token: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val sealed = Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" +
            Base64.encodeToString(cipher.doFinal(token.encodeToByteArray()), Base64.NO_WRAP)
        prefs.edit()
            .putString(CONNECTION, WireJson.encodeToString(Connection.serializer(), connection))
            .putString(TOKEN, sealed)
            .apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "unelora.token"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val CONNECTION = "connection"
        const val TOKEN = "token"
    }
}
