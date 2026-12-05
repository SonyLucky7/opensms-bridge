package io.opensmsbridge.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            val prefs = BridgePrefs(context)
            if (prefs.bridgeEnabled && prefs.serverUrl.isNotBlank() && prefs.pairingKey.length >= 16) {
                val svcIntent = Intent(context, SmsBridgeService::class.java).apply {
                    this.action = SmsBridgeService.ACTION_START
                }
                ContextCompat.startForegroundService(context, svcIntent)
            }
        }
    }
}
