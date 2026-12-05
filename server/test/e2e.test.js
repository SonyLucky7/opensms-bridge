'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../src/index');

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opensms-bridge-test-'));
  const { server } = createServer({
    dataDir: tmpDir,
    adminPassword: 'test-admin-password',
    apiKey: 'test-api-key-123456',
    defaultCountryCode: '+91',
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  let passed = 0;
  async function check(name, fn) {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  }

  try {
    // 1. Health endpoint
    await check('GET /health returns ok & initial stats', async () => {
      const r = await fetch(`${base}/health`);
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.equal(j.ok, true);
      assert.equal(j.service, 'opensms-bridge');
      assert.equal(j.onlineDevices, 0);
    });

    // 2. Unauthorized API request blocked
    await check('POST /api/v1/sms/send rejects missing API key (401)', async () => {
      const r = await fetch(`${base}/api/v1/sms/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: '9876543210', message: 'Hi' }),
      });
      assert.equal(r.status, 401);
    });

    // 3. Admin login + cookie session
    let adminCookie = '';
    await check('POST /api/admin/login rejects wrong password and accepts valid password', async () => {
      const bad = await fetch(`${base}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' }),
      });
      assert.equal(bad.status, 401);

      const good = await fetch(`${base}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'test-admin-password' }),
      });
      assert.equal(good.status, 200);
      adminCookie = good.headers.get('set-cookie').split(';')[0];
      assert.ok(adminCookie.startsWith('osb_session='));
    });

    // 4. Pair Android device
    let pairingKey = '';
    let deviceId = 0;
    await check('POST /api/admin/devices creates hashed pairing key', async () => {
      const r = await fetch(`${base}/api/admin/devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: 'Test Pixel Phone' }),
      });
      assert.equal(r.status, 201);
      const j = await r.json();
      assert.equal(j.ok, true);
      assert.ok(j.pairingKey.startsWith('osb_dev_'));
      pairingKey = j.pairingKey;
      deviceId = j.device.id;
    });

    // 5. Enqueue single SMS + bulk SMS via REST API
    let firstJobId = 0;
    await check('POST /api/v1/sms/send queues SMS and normalizes 10-digit Indian phone', async () => {
      const r = await fetch(`${base}/api/v1/sms/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'test-api-key-123456',
        },
        body: JSON.stringify({ to: '9876543210', message: 'OTP is 123456', tag: 'otp' }),
      });
      assert.equal(r.status, 201);
      const j = await r.json();
      assert.equal(j.job.phone, '+919876543210');
      assert.equal(j.job.status, 'queued');
      firstJobId = j.job.id;
    });

    let bulkSecondId = 0;
    await check('POST /api/v1/sms/bulk deduplicates and preserves international E.164', async () => {
      const r = await fetch(`${base}/api/v1/sms/bulk`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-api-key-123456',
        },
        body: JSON.stringify({
          recipients: ['+14155551234', '+14155551234', 'bad'],
          message: 'Global test message',
          tag: 'promo',
        }),
      });
      assert.equal(r.status, 201);
      const j = await r.json();
      assert.equal(j.queued, 1);
      assert.deepEqual(j.invalid, ['bad']);
      assert.equal(j.jobs[0].phone, '+14155551234');
      bulkSecondId = j.jobs[0].id;
    });

    // 6. Android phone polls and claims both jobs
    await check('POST /api/device/poll authenticates phone, updates heartbeat, and claims jobs', async () => {
      const r = await fetch(`${base}/api/device/poll`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pairingKey}`,
        },
        body: JSON.stringify({
          deviceModel: 'Google Pixel 8',
          simInfo: 'SIM 1: Jio True5G',
          batteryPct: 87,
          maxJobs: 3,
        }),
      });
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.equal(j.ok, true);
      assert.equal(j.deviceName, 'Test Pixel Phone');
      assert.equal(j.jobs.length, 2);
      assert.equal(j.jobs[0].id, firstJobId);
      assert.equal(j.jobs[1].id, bulkSecondId);
    });

    // 7. Android phone acks first as sent, second as failed
    await check('POST /api/device/ack records sent and failed delivery states accurately', async () => {
      const r1 = await fetch(`${base}/api/device/ack`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pairingKey}`,
        },
        body: JSON.stringify({
          jobId: firstJobId,
          status: 'sent',
          simLabel: 'SIM 1: Jio True5G',
        }),
      });
      assert.equal(r1.status, 200);

      const r2 = await fetch(`${base}/api/device/ack`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pairingKey}`,
        },
        body: JSON.stringify({
          jobId: bulkSecondId,
          status: 'failed',
          errorDetail: 'Carrier rejected international SMS',
          simLabel: 'SIM 1: Jio True5G',
        }),
      });
      assert.equal(r2.status, 200);

      const st1 = await (await fetch(`${base}/api/v1/sms/status/${firstJobId}`, {
        headers: { 'x-api-key': 'test-api-key-123456' },
      })).json();
      assert.equal(st1.job.status, 'sent');

      const st2 = await (await fetch(`${base}/api/v1/sms/status/${bulkSecondId}`, {
        headers: { 'x-api-key': 'test-api-key-123456' },
      })).json();
      assert.equal(st2.job.status, 'failed');
      assert.equal(st2.job.errorDetail, 'Carrier rejected international SMS');
    });

    // 8. Retry failed job works
    await check('POST /api/admin/messages/:id/retry requeues failed job', async () => {
      const r = await fetch(`${base}/api/admin/messages/${bulkSecondId}/retry`, {
        method: 'POST',
        headers: { Cookie: adminCookie },
      });
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.equal(j.job.status, 'queued');
    });

    // 9. Revoke device immediately blocks polling (401)
    await check('DELETE /api/admin/devices/:id immediately revokes device pairing key', async () => {
      const del = await fetch(`${base}/api/admin/devices/${deviceId}`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      });
      assert.equal(del.status, 200);

      const pollAfter = await fetch(`${base}/api/device/poll`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pairingKey}`,
        },
        body: JSON.stringify({ deviceModel: 'Google Pixel 8' }),
      });
      assert.equal(pollAfter.status, 401);
    });

    // 10. Dashboard HTML loads cleanly
    await check('GET / serves OpenSMS Bridge Web Dashboard HTML', async () => {
      const r = await fetch(`${base}/`);
      assert.equal(r.status, 200);
      const html = await r.text();
      assert.ok(html.includes('OpenSMS Bridge'));
      assert.ok(html.includes('Free Self-Hosted Android SIM SMS Gateway'));
    });

    console.log(`\nAll ${passed} E2E tests passed!`);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
