package dev.haelp.dsh.data

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import kotlinx.serialization.Serializable

private val encoder = Base64.getUrlEncoder().withoutPadding()

/** One pairing attempt. Only the app that started it can redeem the code it ends in. */
@Serializable
data class Pairing(val verifier: String, val state: String) {
    val challenge: String
        get() = encoder.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

    companion object {
        fun start(random: SecureRandom = SecureRandom()): Pairing {
            fun token(size: Int) = encoder.encodeToString(ByteArray(size).also(random::nextBytes))
            return Pairing(verifier = token(32), state = token(16))
        }
    }
}
