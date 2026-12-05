package io.opensmsbridge.app

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.telephony.SmsManager
import androidx.core.content.ContextCompat
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

data class DispatchResult(
    val sent: Boolean,
    val errorDetail: String,
)

object SmsDispatcher {
    private val reqCounter = AtomicInteger(1000)

    fun normalizePhone(rawPhone: String, defaultCountryCode: String): String {
        val trimmed = rawPhone.trim()
        val digits = trimmed.replace(Regex("\\D"), "")
        if (digits.isEmpty()) return ""

        // Respect explicit international E.164 numbers (e.g., +14155551234, +919876543210)
        if (trimmed.startsWith("+")) {
            return "+$digits"
        }

        val ccDigits = defaultCountryCode.replace(Regex("\\D"), "")
        if (ccDigits.isNotEmpty() && digits.length == 10) {
            return "+$ccDigits$digits"
        }

        return digits
    }

    fun sendSms(
        context: Context,
        phone: String,
        message: String,
        subscriptionId: Int,
        defaultCountryCode: String = "",
    ): DispatchResult {
        val normalized = normalizePhone(phone, defaultCountryCode)
        if (normalized.length < 6) {
            return DispatchResult(false, "Invalid recipient phone number")
        }

        val smsManager = resolveSmsManager(context, subscriptionId)
            ?: return DispatchResult(false, "SMS hardware unavailable on this device")

        val parts = smsManager.divideMessage(message)
        if (parts.isEmpty()) {
            return DispatchResult(false, "Empty SMS message")
        }

        val action = "io.opensmsbridge.app.SMS_SENT_${reqCounter.incrementAndGet()}"
        val latch = CountDownLatch(parts.size)
        val firstFailure = AtomicReference<String?>(null)

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                if (resultCode != Activity.RESULT_OK) {
                    val reason = mapSmsErrorCode(resultCode)
                    firstFailure.compareAndSet(null, reason)
                }
                latch.countDown()
            }
        }

        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(action),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )

        return try {
            val piFlags = PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
            if (parts.size == 1) {
                val sentIntent = PendingIntent.getBroadcast(
                    context,
                    reqCounter.incrementAndGet(),
                    Intent(action).setPackage(context.packageName),
                    piFlags,
                )
                smsManager.sendTextMessage(normalized, null, parts[0], sentIntent, null)
            } else {
                val sentIntents = ArrayList<PendingIntent>(parts.size)
                for (i in parts.indices) {
                    sentIntents.add(
                        PendingIntent.getBroadcast(
                            context,
                            reqCounter.incrementAndGet(),
                            Intent(action).setPackage(context.packageName),
                            piFlags,
                        )
                    )
                }
                smsManager.sendMultipartTextMessage(normalized, null, parts, sentIntents, null)
            }

            val completed = latch.await(25, TimeUnit.SECONDS)
            if (!completed) {
                DispatchResult(false, "Carrier SMS confirmation timed out (check SIM signal)")
            } else {
                val err = firstFailure.get()
                if (err == null) {
                    DispatchResult(true, "")
                } else {
                    DispatchResult(false, err)
                }
            }
        } catch (sec: SecurityException) {
            DispatchResult(false, "SMS permission denied on device")
        } catch (ex: Exception) {
            DispatchResult(false, ex.message ?: "Failed to send SMS via SIM")
        } finally {
            try {
                context.unregisterReceiver(receiver)
            } catch (_: Exception) {
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun resolveSmsManager(context: Context, subscriptionId: Int): SmsManager? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val base = context.getSystemService(SmsManager::class.java) ?: return null
                if (subscriptionId >= 0) {
                    base.createForSubscriptionId(subscriptionId)
                } else {
                    base
                }
            } else {
                if (subscriptionId >= 0) {
                    SmsManager.getSmsManagerForSubscriptionId(subscriptionId)
                } else {
                    SmsManager.getDefault()
                }
            }
        } catch (_: Exception) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    context.getSystemService(SmsManager::class.java)
                } else {
                    SmsManager.getDefault()
                }
            } catch (_: Exception) {
                null
            }
        }
    }

    private fun mapSmsErrorCode(code: Int): String {
        return when (code) {
            SmsManager.RESULT_ERROR_NO_SERVICE -> "SIM has no cellular signal"
            SmsManager.RESULT_ERROR_RADIO_OFF -> "Phone is in Airplane mode or SIM disabled"
            SmsManager.RESULT_ERROR_NULL_PDU -> "Carrier rejected SMS format (NULL PDU)"
            SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "Android/SIM SMS rate limit exceeded"
            SmsManager.RESULT_ERROR_SHORT_CODE_NOT_ALLOWED -> "Short code blocked by carrier"
            SmsManager.RESULT_ERROR_GENERIC_FAILURE -> "Carrier rejected SMS (check SIM balance/SMS pack)"
            else -> "Carrier error code $code"
        }
    }
}
