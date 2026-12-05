package io.opensmsbridge.app

import android.content.Context
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class BridgePrefs(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)

    var serverUrl: String
        get() = prefs.getString(KEY_SERVER_URL, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SERVER_URL, normalizeBaseUrl(value)).apply()

    var pairingKey: String
        get() = prefs.getString(KEY_PAIRING_KEY, "") ?: ""
        set(value) = prefs.edit().putString(KEY_PAIRING_KEY, value.trim()).apply()

    var simSubscriptionId: Int
        get() = prefs.getInt(KEY_SIM_SUB_ID, -1)
        set(value) = prefs.edit().putInt(KEY_SIM_SUB_ID, value).apply()

    var simDisplayName: String
        get() = prefs.getString(KEY_SIM_LABEL, "Default SIM") ?: "Default SIM"
        set(value) = prefs.edit().putString(KEY_SIM_LABEL, value).apply()

    var defaultCountryCode: String
        get() = prefs.getString(KEY_COUNTRY_CODE, "") ?: ""
        set(value) = prefs.edit().putString(KEY_COUNTRY_CODE, value.trim()).apply()

    var pollIntervalSec: Int
        get() = prefs.getInt(KEY_POLL_INTERVAL_SEC, 5).coerceIn(3, 60)
        set(value) = prefs.edit().putInt(KEY_POLL_INTERVAL_SEC, value.coerceIn(3, 60)).apply()

    var bridgeEnabled: Boolean
        get() = prefs.getBoolean(KEY_ENABLED, false)
        set(value) = prefs.edit().putBoolean(KEY_ENABLED, value).apply()

    var lastStatusText: String
        get() = prefs.getString(KEY_LAST_STATUS, "Stopped") ?: "Stopped"
        set(value) = prefs.edit().putString(KEY_LAST_STATUS, value).apply()

    @Synchronized
    fun getSentCountToday(): Int {
        val today = localDateKey()
        val storedDate = prefs.getString(KEY_SENT_DATE, "")
        return if (storedDate == today) prefs.getInt(KEY_SENT_COUNT, 0) else 0
    }

    @Synchronized
    fun incrementSentToday(): Int {
        val today = localDateKey()
        val next = getSentCountToday() + 1
        prefs.edit()
            .putString(KEY_SENT_DATE, today)
            .putInt(KEY_SENT_COUNT, next)
            .apply()
        return next
    }

    @Synchronized
    fun appendLog(line: String) {
        val ts = localTimeShort()
        val entry = "$ts · $line"
        val list = getLogs().toMutableList()
        list.add(0, entry)
        while (list.size > 40) {
            list.removeAt(list.lastIndex)
        }
        val arr = JSONArray()
        for (item in list) arr.put(item)
        prefs.edit().putString(KEY_LOGS, arr.toString()).apply()
    }

    @Synchronized
    fun getLogs(): List<String> {
        val raw = prefs.getString(KEY_LOGS, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            val result = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                result.add(arr.optString(i, ""))
            }
            result
        } catch (_: Exception) {
            emptyList()
        }
    }

    companion object {
        private const val PREF_NAME = "opensms_bridge_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_PAIRING_KEY = "pairing_key"
        private const val KEY_SIM_SUB_ID = "sim_sub_id"
        private const val KEY_SIM_LABEL = "sim_label"
        private const val KEY_COUNTRY_CODE = "country_code"
        private const val KEY_POLL_INTERVAL_SEC = "poll_interval_sec"
        private const val KEY_ENABLED = "bridge_enabled"
        private const val KEY_LAST_STATUS = "last_status"
        private const val KEY_SENT_DATE = "sent_date"
        private const val KEY_SENT_COUNT = "sent_count"
        private const val KEY_LOGS = "activity_logs"

        fun normalizeBaseUrl(raw: String): String {
            var clean = raw.trim().trimEnd('/')
            val suffixes = listOf(
                "/api/device/poll",
                "/api/sms/device/poll",
                "/dashboard",
                "/admin",
                "/sms",
            )
            for (suffix in suffixes) {
                if (clean.endsWith(suffix, ignoreCase = true)) {
                    clean = clean.dropLast(suffix.length).trimEnd('/')
                }
            }
            return clean
        }

        private fun localDateKey(): String {
            val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            sdf.timeZone = TimeZone.getDefault()
            return sdf.format(Date())
        }

        private fun localTimeShort(): String {
            val sdf = SimpleDateFormat("HH:mm:ss", Locale.US)
            sdf.timeZone = TimeZone.getDefault()
            return sdf.format(Date())
        }
    }
}
