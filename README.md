# OpenSMS Bridge

**Turn any Android phone into a free, self-hosted, dual-SIM SMS Gateway with a REST API and Web Dashboard.**

No Twilio fees, no third-party SMS clouds, no DLT middlemen for personal/internal notifications, and zero external npm dependencies. Send OTPs, alerts, appointment reminders, and bulk messages directly through your own Android SIM card plan.

**[Live Website & Interactive Preview](https://opensms-bridge.sonylucky46hac.workers.dev/)** · **[Download APK v1.0.0](https://github.com/SonyLucky7/opensms-bridge/releases/download/v1.0.0/OpenSMS-Bridge.apk)**

[![Live Demo](https://img.shields.io/badge/Live%20Preview-opensms--bridge-059669.svg)](https://opensms-bridge.sonylucky46hac.workers.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-059669.svg)](LICENSE)
[![Android 8+](https://img.shields.io/badge/Android-8.0%2B-0f172a.svg)](android-app)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B%20(Zero%20Deps)-059669.svg)](server)

---

## How It Works

```text
Your App / Script / Dashboard
        │  POST /api/v1/sms/send  (x-api-key)
        ▼
┌──────────────────────────────┐
│   OpenSMS Bridge Server      │  ← Self-hosted (Node.js / Docker / Render)
│   Queue + Web Dashboard      │
└──────────────────────────────┘
        ▲  POST /api/device/poll  (Bearer osb_dev_...)
        │  POST /api/device/ack   (sent / failed + SIM info)
┌──────────────────────────────┐
│   OpenSMS Bridge Android App │  ← Any Android 8+ phone (SIM 1 / SIM 2)
│   Foreground Service         │
└──────────────────────────────┘
        │  Native Android SmsManager
        ▼
   Recipient's Phone (SMS)
```

---

## Key Features

- **100% Free & Self-Hosted (MIT Licensed):** Your phone, your SIM, your server, your data.
- **Dual-SIM Support:** Pick **SIM 1**, **SIM 2**, or **Default SIM** directly inside the Android app.
- **Zero-Dependency Node.js Server:** Pure Node.js (`>= 18`), runs in 1 second with no `npm install` bloat or native C++ build errors.
- **Built-in Web Dashboard:** Pair/revoke phones, view live phone online/battery/SIM status, send single or bulk SMS, inspect logs, and retry failed jobs.
- **Reliable Background Delivery:** Android Foreground Service, auto-start on boot, adaptive burst polling (2.5s when active, configurable 3s–30s when idle), multipart long-SMS support, polite 3-second carrier spacing, and automatic stale-job recovery.
- **Clean REST API + Webhooks:** Trigger SMS from Node.js, Python, PHP, Next.js, Go, n8n, or Zapier with optional delivery webhook callbacks.
- **International E.164 Ready:** Works worldwide with `+countrycode` numbers plus an optional default country code setting.
- **Bring Your Own Backend:** Connect the Android APK to your own existing Next.js / Laravel / Django / Go backend by implementing just 2 simple JSON endpoints (`/api/device/poll` and `/api/device/ack`).

---

## 2-Minute Quickstart

### 1. Start the Server

#### Option A: Node.js (Fastest — zero dependencies)
```bash
git clone https://github.com/SonyLucky7/opensms-bridge.git
cd opensms-bridge/server
node src/index.js
```

On first boot, the server prints your auto-generated **Admin Password** and **API Key** and opens the Web Dashboard at `http://localhost:3000`.

*(Optional: copy `server/.env.example` to `server/.env` to set your own `ADMIN_PASSWORD`, `API_KEY`, `DEFAULT_COUNTRY_CODE`, or `WEBHOOK_URL`.)*

#### Option B: Docker Compose
```bash
git clone https://github.com/SonyLucky7/opensms-bridge.git
cd opensms-bridge
ADMIN_PASSWORD=choose-a-strong-password docker compose up -d
```

#### Option C: Free Cloud Hosting (Render / Railway / Fly.io)
Deploy directly using the included [`render.yaml`](render.yaml) or [`Dockerfile`](Dockerfile) so your phone can connect over HTTPS from anywhere on mobile data or Wi-Fi.

---

### 2. Install & Pair the Android App

1. Download **`OpenSMS-Bridge.apk`** from the [GitHub Releases](https://github.com/SonyLucky7/opensms-bridge/releases/latest) page (or build it yourself from [`android-app/`](android-app)).
2. Install the APK on your Android phone (Android 8.0+).
3. Open your server's Web Dashboard → **Android Devices** tab → click **Generate Pairing Key**.
4. In the **OpenSMS Bridge** Android app:
   - Tap **Grant SMS Access** and **Keep Alive Mode** (disables battery killing).
   - Enter your **Server Base URL** (e.g. `https://sms.yourdomain.com` or `http://192.168.1.10:3000` on Wi-Fi).
   - Paste your **Device Pairing Key** (`osb_dev_...`).
   - Select **SIM 1** or **SIM 2**, optional **Default Country Code**, and **Poll Interval**.
   - Tap **Start SMS Bridge**.

Your dashboard will immediately show the phone as **ONLINE** along with its model, active SIM, and battery percentage.

---

## REST API Reference

Authenticate all `/api/v1/*` requests using either `x-api-key: <API_KEY>` or `Authorization: Bearer <API_KEY>`.

### Send Single SMS
`POST /api/v1/sms/send`

```bash
curl -X POST "http://localhost:3000/api/v1/sms/send" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{
    "to": "+919876543210",
    "message": "Your verification code is 482910.",
    "tag": "otp"
  }'
```

**Response (`201 Created`):**
```json
{
  "ok": true,
  "job": {
    "id": 1,
    "to": "+919876543210",
    "message": "Your verification code is 482910.",
    "tag": "otp",
    "status": "queued",
    "createdAt": "2026-12-05T06:30:00.000Z"
  }
}
```

### Send Bulk SMS (up to 500 recipients per request)
`POST /api/v1/sms/bulk`

```bash
curl -X POST "http://localhost:3000/api/v1/sms/bulk" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{
    "recipients": ["+919876543210", "+14155551234"],
    "message": "Scheduled maintenance starts at 10 PM.",
    "tag": "alert"
  }'
```

### Check Delivery Status
`GET /api/v1/sms/status/:id`

Returns `queued`, `claimed`, `sent`, or `failed` (with `simLabel`, `completedAt`, and `errorDetail` if failed).

### List Messages & Connected Devices
- `GET /api/v1/sms/messages?limit=50&status=sent`
- `GET /api/v1/devices`
- `GET /health` *(public health check)*

### Delivery Webhooks (Optional)
Set `WEBHOOK_URL` in `.env` (or pass `"webhookUrl"` per SMS request) to receive an HTTP `POST` whenever the Android phone confirms delivery or failure:

```json
{
  "event": "sms.sent",
  "job": {
    "id": 1,
    "to": "+919876543210",
    "status": "sent",
    "simLabel": "SIM 1: Jio True5G",
    "completedAt": "2026-12-05T06:30:04.210Z"
  }
}
```

---

## Using Only the Android App With Your Own Backend

Want to integrate **OpenSMS Bridge** directly into your existing Next.js, Laravel, Django, Express, or Go app? Just expose these two Bearer-authenticated endpoints:

1. **`POST /api/device/poll`** (`Authorization: Bearer <pairing_key>`)
   - Request body: `{ "deviceModel": "Pixel 8", "simInfo": "SIM 1: Carrier", "batteryPct": 85, "maxJobs": 3 }`
   - Expected response:
     ```json
     {
       "ok": true,
       "deviceName": "Office Phone",
       "jobs": [
         { "id": 101, "phone": "+14155551234", "message": "Hello!", "tag": "otp" }
       ]
     }
     ```
2. **`POST /api/device/ack`** (`Authorization: Bearer <pairing_key>`)
   - Request body: `{ "jobId": 101, "status": "sent", "errorDetail": "", "simLabel": "SIM 1: Carrier" }`
   - Expected response: `{ "ok": true }`

---

## Building the Android APK From Source

Requires **JDK 17** and the **Android SDK (API 34)**:

```bash
cd android-app
./gradlew assembleRelease
# Output: android-app/app/build/outputs/apk/release/app-release.apk
```

To sign with your own release keystore, create `android-app/keystore.properties` (gitignored) or set environment variables `OSB_KEYSTORE_PATH`, `OSB_KEYSTORE_PASSWORD`, `OSB_KEY_ALIAS`, and `OSB_KEY_PASSWORD`.

---

## Security & Responsible Use

- Pairing keys are stored as **SHA-256 hashes** on the server and compared with constant-time verification.
- Revoking a device key from the dashboard immediately disconnects the phone (`HTTP 401`).
- Use **HTTPS** whenever hosting on the public internet; `http://` is intended only for trusted private Wi-Fi/LAN setups.
- Always respect your mobile carrier's daily SMS limits and local telecom regulations (e.g., avoid unsolicited spam; obtain recipient consent).

---

## License

Released under the [MIT License](LICENSE). Free for personal, academic, and commercial use.
