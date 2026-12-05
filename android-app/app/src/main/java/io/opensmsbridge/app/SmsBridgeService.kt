package io.opensmsbridge.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class SmsBridgeService : Service() {
    private lateinit var prefs: BridgePrefs
    private val running = AtomicBoolean(false)
    private val wakeSignal = Object()
    private val worker = Executors.newSingleThreadExecutor()

    @Volatile
    private var burstUntilMs: Long = 0L

    override fun onCreate() {
        super.onCreate()
        prefs = BridgePrefs(this)
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                prefs.bridgeEnabled = false
                prefs.lastStatusText = "Stopped"
                prefs.appendLog("Bridge stopped")
                stopBridgeAndSelf()
                return START_NOT_STICKY
            }
            ACTION_CHECK_NOW -> {
                burstUntilMs = System.currentTimeMillis() + 30_000L
                synchronized(wakeSignal) { wakeSignal.notifyAll() }
                if (running.get()) return START_STICKY
            }
        }

        val token = prefs.pairingKey
        val serverUrl = prefs.serverUrl
        if (serverUrl.isBlank() || token.length < 16) {
            prefs.bridgeEnabled = false
            prefs.lastStatusText = "Missing Server URL or Pairing Key"
            broadcastUiUpdate()
            stopSelf()
            return START_NOT_STICKY
        }

        prefs.bridgeEnabled = true
        promoteToForeground("Connecting to $serverUrl...")

        if (running.compareAndSet(false, true)) {
            prefs.appendLog("OpenSMS Bridge started (${prefs.simDisplayName})")
            broadcastUiUpdate()
            worker.execute { runPollingLoop() }
        } else {
            synchronized(wakeSignal) { wakeSignal.notifyAll() }
        }

        return START_STICKY
    }

    private fun runPollingLoop() {
        val model = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        var consecutiveErrors = 0

        while (running.get() && prefs.bridgeEnabled) {
            val token = prefs.pairingKey
            val url = prefs.serverUrl
            if (url.isBlank() || token.length < 16) {
                prefs.lastStatusText = "Server URL or Pairing Key cleared — stopped"
                prefs.bridgeEnabled = false
                broadcastUiUpdate()
                break
            }

            val batteryPct = readBatteryPercent()
            val simLabel = prefs.simDisplayName
            val result = BridgeApiClient.poll(url, token, model, simLabel, batteryPct)

            if (!result.ok) {
                consecutiveErrors++
                val msg = if (result.httpCode == 401) {
                    "Unauthorized key — generate a new Pairing Key in your dashboard"
                } else {
                    "Connection issue: ${result.errorMessage}"
                }
                prefs.lastStatusText = msg
                if (consecutiveErrors == 1 || consecutiveErrors % 6 == 0) {
                    prefs.appendLog(msg)
                }
                updateNotification(msg)
                broadcastUiUpdate()

                if (result.httpCode == 401) {
                    prefs.bridgeEnabled = false
                    break
                }
                sleepInterruptible(minOf(60_000L, 10_000L * consecutiveErrors))
                continue
            }

            consecutiveErrors = 0
            val sentToday = prefs.getSentCountToday()
            val activeStatus = "Online · Connected (${result.deviceName}) · Sent today: $sentToday"
            prefs.lastStatusText = activeStatus
            updateNotification(activeStatus)
            broadcastUiUpdate()

            if (result.jobs.isNotEmpty()) {
                // Enter fast burst polling for 60s when traffic is active
                burstUntilMs = System.currentTimeMillis() + 60_000L

                for ((index, job) in result.jobs.withIndex()) {
                    if (!running.get() || !prefs.bridgeEnabled) break

                    val dispatch = SmsDispatcher.sendSms(
                        context = this,
                        phone = job.phone,
                        message = job.message,
                        subscriptionId = prefs.simSubscriptionId,
                        defaultCountryCode = prefs.defaultCountryCode,
                    )

                    if (dispatch.sent) {
                        val updatedToday = prefs.incrementSentToday()
                        BridgeApiClient.ack(url, token, job.id, "sent", "", simLabel)
                        prefs.appendLog("SENT -> ${job.phone} (${job.tag}) [$simLabel]")
                        val status = "Online · Sent to ${job.phone} · Today: $updatedToday"
                        prefs.lastStatusText = status
                        updateNotification(status)
                    } else {
                        BridgeApiClient.ack(url, token, job.id, "failed", dispatch.errorDetail, simLabel)
                        prefs.appendLog("FAILED -> ${job.phone}: ${dispatch.errorDetail}")
                        prefs.lastStatusText = "Failed -> ${job.phone}: ${dispatch.errorDetail}"
                    }
                    broadcastUiUpdate()

                    // Polite 3-second carrier spacing between back-to-back SIM SMS
                    if (index < result.jobs.lastIndex) {
                        sleepInterruptible(3_000L)
                    }
                }
            }

            sleepInterruptible(computeNextPollDelayMs())
        }

        running.set(false)
        broadcastUiUpdate()
        stopSelf()
    }

    /**
     * Adaptive polling stays snappy during bursts while conserving battery when idle:
     *  - Burst (within 60s of an SMS or manual check): 2.5s
     *  - Steady state: user-selected pollIntervalSec (default 5s)
     */
    private fun computeNextPollDelayMs(): Long {
        if (System.currentTimeMillis() < burstUntilMs) {
            return 2_500L
        }
        return prefs.pollIntervalSec * 1_000L
    }

    private fun sleepInterruptible(ms: Long) {
        synchronized(wakeSignal) {
            try {
                wakeSignal.wait(ms)
            } catch (_: InterruptedException) {
            }
        }
    }

    private fun readBatteryPercent(): Int {
        return try {
            val bm = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        } catch (_: Exception) {
            -1
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "OpenSMS Bridge Active Service",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Keeps the OpenSMS Bridge connected to your server"
                setShowBadge(false)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            1,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_sms)
            .setContentTitle("OpenSMS Bridge Active")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openIntent)
            .build()
    }

    private fun promoteToForeground(text: String) {
        val notification = buildNotification(text)
        val fgType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgType)
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm?.notify(NOTIFICATION_ID, buildNotification(text))
    }

    private fun stopBridgeAndSelf() {
        running.set(false)
        synchronized(wakeSignal) { wakeSignal.notifyAll() }
        broadcastUiUpdate()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun broadcastUiUpdate() {
        val i = Intent(ACTION_UI_UPDATE).setPackage(packageName)
        sendBroadcast(i)
    }

    override fun onDestroy() {
        running.set(false)
        synchronized(wakeSignal) { wakeSignal.notifyAll() }
        worker.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_START = "io.opensmsbridge.app.START"
        const val ACTION_STOP = "io.opensmsbridge.app.STOP"
        const val ACTION_CHECK_NOW = "io.opensmsbridge.app.CHECK_NOW"
        const val ACTION_UI_UPDATE = "io.opensmsbridge.app.UI_UPDATE"

        private const val CHANNEL_ID = "opensms_bridge_channel"
        private const val NOTIFICATION_ID = 8001

        fun isRunning(prefs: BridgePrefs): Boolean = prefs.bridgeEnabled
    }
}
