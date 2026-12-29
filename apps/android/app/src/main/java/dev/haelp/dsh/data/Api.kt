package dev.haelp.dsh.data

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** DSH answered with a failure. */
class ApiException(val status: Int, message: String) : IOException(message) {
    /** Sending the same request again cannot succeed. */
    val permanent: Boolean get() = isPermanent(status)

    companion object {
        /** 401 is not here: pairing again makes the same request valid. */
        fun isPermanent(status: Int): Boolean = status in 400..499 && status !in setOf(401, 408, 425, 429)
    }
}

class NotPairedException : IOException("This phone is not paired")

@Serializable
private data class TokenResponse(val token: String)

@Serializable
private data class AnswerResponse(val status: String)

/** The DSH host, reached through the public origin with this phone's own token. */
class Api(val origin: String, private val vault: Vault) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    /** For buttons: a broadcast receiver has about ten seconds in total. */
    private val quick = http.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()

    fun pairingUrl(pairing: Pairing, name: String): String = origin.toHttpUrl().newBuilder()
        .addPathSegments("auth/device")
        .addQueryParameter("challenge", pairing.challenge)
        .addQueryParameter("state", pairing.state)
        .addQueryParameter("name", name.take(80))
        .build().toString()

    suspend fun redeem(code: String, verifier: String) {
        val body = buildJsonObject { put("code", code); put("verifier", verifier) }
        vault.save(json.decodeFromString<TokenResponse>(send(http, "POST", "/auth/device/token", body, token = null)).token)
    }

    suspend fun revoke() {
        send(quick, "POST", "/auth/device/revoke", JsonObject(emptyMap()), requireToken())
    }

    suspend fun summary(): Summary = json.decodeFromString(call(http, "GET", "/notify/app/summary"))

    suspend fun transcript(sessionId: String): Transcript {
        val path = "$origin/notify/app/transcript".toHttpUrl().newBuilder().addQueryParameter("session", sessionId).build()
        return json.decodeFromString(call(http, "GET", "${path.encodedPath}?${path.encodedQuery}"))
    }

    /** @return false when the request was already settled elsewhere. */
    suspend fun answer(answer: Answer): Boolean =
        json.decodeFromString<AnswerResponse>(call(quick, "POST", "/notify/app/answer", json.encodeToJsonElement(answer))).status == "answered"

    suspend fun stop(sessionId: String) {
        call(quick, "POST", "/notify/app/stop", buildJsonObject { put("sessionId", sessionId) })
    }

    /** @param sessionId null pauses or resumes every running session. */
    suspend fun pause(paused: Boolean, sessionId: String? = null) {
        call(quick, "POST", "/notify/app/pause", buildJsonObject {
            put("paused", paused)
            if (sessionId != null) put("sessionId", sessionId)
        })
    }

    suspend fun setMode(mode: Mode) {
        call(quick, "POST", "/notify/settings", buildJsonObject { put("mode", json.encodeToJsonElement(mode)) })
    }

    suspend fun prompt(request: PromptRequest) {
        call(http, "POST", "/notify/app/prompt", json.encodeToJsonElement(request))
    }

    suspend fun subscribe(subscription: PushSubscription, label: String, live: Boolean, replaces: String?) {
        call(http, "POST", "/notify/subscribe", buildJsonObject {
            put("subscription", json.encodeToJsonElement(subscription))
            put("label", label)
            put("kind", "app")
            put("live", live)
            if (replaces != null) put("replaces", replaces)
        })
    }

    private fun requireToken(): String = vault.token.value ?: throw NotPairedException()

    private suspend fun call(client: OkHttpClient, method: String, path: String, body: JsonElement? = null): String =
        send(client, method, path, body, requireToken())

    private suspend fun send(client: OkHttpClient, method: String, path: String, body: JsonElement?, token: String?): String {
        val request = Request.Builder()
            .url("$origin$path")
            .method(method, body?.toString()?.toRequestBody("application/json".toMediaType()))
            .apply { if (token != null) header("Authorization", "Bearer $token") }
            .build()
        return runInterruptible(Dispatchers.IO) {
            client.newCall(request).execute().use { response ->
                val text = response.body.string()
                if (response.isSuccessful) return@use text
                val fields = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
                fun field(name: String) = (fields?.get(name) as? JsonPrimitive)?.contentOrNull
                if (token != null && response.code == 401 && field("error") == "device-unknown") {
                    vault.clear(expected = token)
                    throw NotPairedException()
                }
                throw ApiException(response.code, field("message") ?: "DSH answered ${response.code}")
            }
        }
    }
}
