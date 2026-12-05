package io.opensmsbridge.app

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

data class SmsJob(
    val id: String,
    val phone: String,
    val tag: String,
    val message: String,
)

data class PollResult(
    val ok: Boolean,
    val httpCode: Int,
    val deviceName: String,
    val jobs: List<SmsJob>,
    val errorMessage: String,
)

object BridgeApiClient {
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 15_000

    fun poll(
        serverUrl: String,
        pairingKey: String,
        deviceModel: String,
        simInfo: String,
        batteryPct: Int,
    ): PollResult {
        val cleanBase = BridgePrefs.normalizeBaseUrl(serverUrl)
        val payload = JSONObject().apply {
            put("deviceModel", deviceModel)
            put("simInfo", simInfo)
            if (batteryPct in 0..100) put("batteryPct", batteryPct)
            put("maxJobs", 3)
        }

        return try {
            val (code, body) = postJson("$cleanBase/api/device/poll", pairingKey, payload)
            val trimmed = body.trim()
            if (trimmed.startsWith("<")) {
                return PollResult(
                    ok = false,
                    httpCode = code,
                    deviceName = "",
                    jobs = emptyList(),
                    errorMessage = "Server returned HTML (HTTP $code). Check your Base URL.",
                )
            }

            val json = if (trimmed.isNotEmpty()) JSONObject(trimmed) else JSONObject()
            if (code in 200..299 && json.optBoolean("ok", false)) {
                val arr = json.optJSONArray("jobs")
                val jobs = ArrayList<SmsJob>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val item = arr.optJSONObject(i) ?: continue
                        val rawId = item.opt("id")?.toString()?.trim().orEmpty()
                        val phone = item.optString("phone", "").trim()
                        val msg = item.optString("message", "").trim()
                        val tag = item.optString("tag", item.optString("category", "sms"))
                        if (rawId.isNotEmpty() && phone.length >= 6 && msg.isNotEmpty()) {
                            jobs.add(SmsJob(rawId, phone, tag, msg))
                        }
                    }
                }
                PollResult(
                    ok = true,
                    httpCode = code,
                    deviceName = json.optString("deviceName", "Android Device"),
                    jobs = jobs,
                    errorMessage = "",
                )
            } else {
                PollResult(
                    ok = false,
                    httpCode = code,
                    deviceName = "",
                    jobs = emptyList(),
                    errorMessage = json.optString("message", "Server returned HTTP $code"),
                )
            }
        } catch (ex: Exception) {
            PollResult(
                ok = false,
                httpCode = 0,
                deviceName = "",
                jobs = emptyList(),
                errorMessage = ex.message ?: "Network error",
            )
        }
    }

    fun ack(
        serverUrl: String,
        pairingKey: String,
        jobId: String,
        status: String,
        errorDetail: String,
        simLabel: String,
    ): Boolean {
        val cleanBase = BridgePrefs.normalizeBaseUrl(serverUrl)
        val payload = JSONObject().apply {
            val numericId = jobId.toLongOrNull()
            if (numericId != null) {
                put("jobId", numericId)
            } else {
                put("jobId", jobId)
            }
            put("status", status)
            put("errorDetail", errorDetail.take(240))
            put("simLabel", simLabel.take(40))
        }

        repeat(2) { attempt ->
            try {
                val (code, _) = postJson("$cleanBase/api/device/ack", pairingKey, payload)
                if (code in 200..299) return true
            } catch (_: Exception) {
                if (attempt == 0) {
                    try {
                        Thread.sleep(1500)
                    } catch (_: InterruptedException) {
                        return false
                    }
                }
            }
        }
        return false
    }

    private fun postJson(urlStr: String, token: String, body: JSONObject): Pair<Int, String> {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            doInput = true
            doOutput = true
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("User-Agent", "OpenSMS-Bridge-Android/1.0")
        }

        return try {
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(body.toString())
                writer.flush()
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = if (stream != null) {
                BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            } else {
                ""
            }
            Pair(code, text)
        } finally {
            conn.disconnect()
        }
    }
}
