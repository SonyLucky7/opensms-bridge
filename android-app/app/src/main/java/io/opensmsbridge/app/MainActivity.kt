package io.opensmsbridge.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.telephony.SubscriptionManager
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.button.MaterialButton

class MainActivity : AppCompatActivity() {

    private lateinit var prefs: BridgePrefs

    private lateinit var tvStatusBadge: TextView
    private lateinit var tvStatusDetail: TextView
    private lateinit var tvPermissionStatus: TextView
    private lateinit var btnGrantPermissions: MaterialButton
    private lateinit var btnBatteryOptimize: MaterialButton
    private lateinit var etServerUrl: EditText
    private lateinit var etPairingKey: EditText
    private lateinit var btnPasteKey: TextView
    private lateinit var spSimSelector: Spinner
    private lateinit var etCountryCode: EditText
    private lateinit var spPollInterval: Spinner
    private lateinit var btnToggleBridge: MaterialButton
    private lateinit var btnCheckNow: MaterialButton
    private lateinit var tvSentTodayCount: TextView
    private lateinit var tvActivityLog: TextView

    private val simOptions = mutableListOf<Pair<Int, String>>()
    private val pollOptions = listOf(
        Pair(3, "Every 3s (Fast)"),
        Pair(5, "Every 5s (Balanced)"),
        Pair(10, "Every 10s (Battery)"),
        Pair(30, "Every 30s (Eco)"),
    )

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        refreshPermissionUi()
        populateSimSpinner()
    }

    private val uiUpdateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            refreshUiState()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        prefs = BridgePrefs(this)

        tvStatusBadge = findViewById(R.id.tvStatusBadge)
        tvStatusDetail = findViewById(R.id.tvStatusDetail)
        tvPermissionStatus = findViewById(R.id.tvPermissionStatus)
        btnGrantPermissions = findViewById(R.id.btnGrantPermissions)
        btnBatteryOptimize = findViewById(R.id.btnBatteryOptimize)
        etServerUrl = findViewById(R.id.etServerUrl)
        etPairingKey = findViewById(R.id.etPairingKey)
        btnPasteKey = findViewById(R.id.btnPasteKey)
        spSimSelector = findViewById(R.id.spSimSelector)
        etCountryCode = findViewById(R.id.etCountryCode)
        spPollInterval = findViewById(R.id.spPollInterval)
        btnToggleBridge = findViewById(R.id.btnToggleBridge)
        btnCheckNow = findViewById(R.id.btnCheckNow)
        tvSentTodayCount = findViewById(R.id.tvSentTodayCount)
        tvActivityLog = findViewById(R.id.tvActivityLog)

        etServerUrl.setText(prefs.serverUrl)
        etPairingKey.setText(prefs.pairingKey)
        etCountryCode.setText(prefs.defaultCountryCode)

        btnGrantPermissions.setOnClickListener { requestRequiredPermissions() }
        btnBatteryOptimize.setOnClickListener { requestIgnoreBatteryOptimizations() }

        btnPasteKey.setOnClickListener {
            val cb = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            val clipText = cb?.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()?.trim()
            if (!clipText.isNullOrBlank()) {
                etPairingKey.setText(clipText)
                Toast.makeText(this, "Pairing key pasted", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "Clipboard is empty", Toast.LENGTH_SHORT).show()
            }
        }

        btnToggleBridge.setOnClickListener {
            if (prefs.bridgeEnabled) {
                stopBridgeService()
            } else {
                startBridgeService()
            }
        }

        btnCheckNow.setOnClickListener {
            if (!prefs.bridgeEnabled) {
                Toast.makeText(this, "Start SMS Bridge first", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            val i = Intent(this, SmsBridgeService::class.java).apply {
                action = SmsBridgeService.ACTION_CHECK_NOW
            }
            ContextCompat.startForegroundService(this, i)
            Toast.makeText(this, "Checking SMS queue...", Toast.LENGTH_SHORT).show()
        }

        refreshPermissionUi()
        populateSimSpinner()
        populatePollSpinner()
        refreshUiState()
    }

    override fun onStart() {
        super.onStart()
        ContextCompat.registerReceiver(
            this,
            uiUpdateReceiver,
            IntentFilter(SmsBridgeService.ACTION_UI_UPDATE),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        refreshPermissionUi()
        refreshUiState()
    }

    override fun onStop() {
        try {
            unregisterReceiver(uiUpdateReceiver)
        } catch (_: Exception) {
        }
        super.onStop()
    }

    private fun requiredPermissions(): Array<String> {
        val list = mutableListOf(
            Manifest.permission.SEND_SMS,
            Manifest.permission.READ_PHONE_STATE,
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            list.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        return list.toTypedArray()
    }

    private fun hasAllPermissions(): Boolean {
        return requiredPermissions().all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun requestRequiredPermissions() {
        permissionLauncher.launch(requiredPermissions())
    }

    @SuppressLint("BatteryLife")
    private fun requestIgnoreBatteryOptimizations() {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm != null && pm.isIgnoringBatteryOptimizations(packageName)) {
            Toast.makeText(this, "Background keep-alive already active", Toast.LENGTH_SHORT).show()
            return
        }
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    private fun refreshPermissionUi() {
        val smsOk = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.SEND_SMS
        ) == PackageManager.PERMISSION_GRANTED
        val phoneOk = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        val batteryOk = pm?.isIgnoringBatteryOptimizations(packageName) == true

        val parts = mutableListOf<String>()
        parts.add(if (smsOk) "SMS: Granted" else "SMS: Required")
        parts.add(if (phoneOk) "SIM Info: Granted" else "SIM Info: Required")
        parts.add(if (batteryOk) "Background: Unrestricted" else "Background: Tap Keep Alive")
        tvPermissionStatus.text = parts.joinToString("  ·  ")

        btnGrantPermissions.isEnabled = !(smsOk && phoneOk)
        btnGrantPermissions.text = if (smsOk && phoneOk) "Permissions OK" else "Grant SMS Access"
        btnBatteryOptimize.text = if (batteryOk) "Keep Alive OK" else "Keep Alive Mode"
    }

    @SuppressLint("MissingPermission")
    private fun populateSimSpinner() {
        simOptions.clear()
        simOptions.add(Pair(-1, "Default SIM (Automatic)"))

        val hasPhonePerm = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED

        if (hasPhonePerm) {
            try {
                val subMgr = getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE) as? SubscriptionManager
                val activeList = subMgr?.activeSubscriptionInfoList.orEmpty()
                for (info in activeList) {
                    val slot = info.simSlotIndex + 1
                    val carrier = info.carrierName?.toString()?.takeIf { it.isNotBlank() } ?: "SIM $slot"
                    simOptions.add(Pair(info.subscriptionId, "SIM $slot: $carrier"))
                }
            } catch (_: Exception) {
            }
        }

        val labels = simOptions.map { it.second }
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, labels).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        spSimSelector.adapter = adapter

        val savedSub = prefs.simSubscriptionId
        val selectedIndex = simOptions.indexOfFirst { it.first == savedSub }.coerceAtLeast(0)
        spSimSelector.setSelection(selectedIndex)

        spSimSelector.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                val choice = simOptions.getOrNull(position) ?: return
                prefs.simSubscriptionId = choice.first
                prefs.simDisplayName = choice.second
            }

            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
    }

    private fun populatePollSpinner() {
        val labels = pollOptions.map { it.second }
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, labels).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        spPollInterval.adapter = adapter

        val savedSec = prefs.pollIntervalSec
        val selectedIdx = pollOptions.indexOfFirst { it.first == savedSec }.let {
            if (it >= 0) it else 1
        }
        spPollInterval.setSelection(selectedIdx)

        spPollInterval.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                val choice = pollOptions.getOrNull(position) ?: return
                prefs.pollIntervalSec = choice.first
            }

            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
    }

    private fun startBridgeService() {
        if (!hasAllPermissions()) {
            requestRequiredPermissions()
            Toast.makeText(this, "Please grant SMS & Phone permissions first", Toast.LENGTH_LONG).show()
            return
        }

        val url = BridgePrefs.normalizeBaseUrl(etServerUrl.text.toString())
        val key = etPairingKey.text.toString().trim()
        val countryCode = etCountryCode.text.toString().trim()

        if (!url.startsWith("https://") && !url.startsWith("http://")) {
            Toast.makeText(this, "Server URL must start with https:// or http://", Toast.LENGTH_LONG).show()
            return
        }
        if (key.length < 16) {
            Toast.makeText(this, "Paste your Device Pairing Key from the dashboard first", Toast.LENGTH_LONG).show()
            return
        }

        etServerUrl.setText(url)
        prefs.serverUrl = url
        prefs.pairingKey = key
        prefs.defaultCountryCode = countryCode
        prefs.bridgeEnabled = true

        val intent = Intent(this, SmsBridgeService::class.java).apply {
            action = SmsBridgeService.ACTION_START
        }
        ContextCompat.startForegroundService(this, intent)
        refreshUiState()
    }

    private fun stopBridgeService() {
        prefs.bridgeEnabled = false
        val intent = Intent(this, SmsBridgeService::class.java).apply {
            action = SmsBridgeService.ACTION_STOP
        }
        startService(intent)
        refreshUiState()
    }

    private fun refreshUiState() {
        val active = SmsBridgeService.isRunning(prefs)
        tvStatusBadge.text = if (active) "RUNNING" else "STOPPED"
        tvStatusBadge.setBackgroundColor(
            ContextCompat.getColor(
                this,
                if (active) R.color.osb_accent else R.color.osb_primary_dark
            )
        )
        tvStatusDetail.text = prefs.lastStatusText

        btnToggleBridge.text = if (active) "Stop SMS Bridge" else "Start SMS Bridge"
        btnToggleBridge.setBackgroundColor(
            ContextCompat.getColor(
                this,
                if (active) R.color.osb_danger else R.color.osb_accent
            )
        )
        btnCheckNow.isEnabled = active
        etServerUrl.isEnabled = !active
        etPairingKey.isEnabled = !active
        etCountryCode.isEnabled = !active

        tvSentTodayCount.text = "Sent Today: ${prefs.getSentCountToday()}"

        val logs = prefs.getLogs()
        tvActivityLog.text = if (logs.isEmpty()) {
            "No activity yet. Enter your Server URL and Pairing Key, then tap Start SMS Bridge."
        } else {
            logs.joinToString("\n")
        }
    }
}
