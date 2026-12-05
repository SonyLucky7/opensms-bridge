'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');
const { BridgeStore } = require('./store');

// Load .env if present (zero external dependency)
function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env) && val !== '') {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

const SESSION_COOKIE = 'osb_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DASHBOARD_HTML = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');

function signSession(secret) {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = `admin.${exp}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySession(cookieHeader, secret) {
  if (!cookieHeader) return false;
  const parts = cookieHeader.split(';').map((c) => c.trim());
  const match = parts.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!match) return false;
  const token = decodeURIComponent(match.slice(SESSION_COOKIE.length + 1));
  const segs = token.split('.');
  if (segs.length !== 3 || segs[0] !== 'admin') return false;
  const exp = Number(segs[1]);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${segs[0]}.${segs[1]}`).digest('hex');
  if (expected.length !== segs[2].length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(segs[2], 'utf8'));
  } catch {
    return false;
  }
}

function extractBearer(req) {
  const auth = req.headers['authorization'] || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function fireWebhook(urlStr, payload) {
  if (!urlStr || (!urlStr.startsWith('http://') && !urlStr.startsWith('https://'))) return;
  fetch(urlStr, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'OpenSMS-Bridge-Webhook/1.0',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}

function createServer(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const webhookDefault = options.webhookUrl ?? process.env.WEBHOOK_URL ?? '';
  const apkDownloadUrl =
    options.apkDownloadUrl ??
    process.env.APK_DOWNLOAD_URL ??
    'https://github.com/SonyLucky7/opensms-bridge/releases/latest';

  const store = new BridgeStore(dataDir, {
    adminPassword: options.adminPassword ?? process.env.ADMIN_PASSWORD ?? '',
    apiKey: options.apiKey ?? process.env.API_KEY ?? '',
    defaultCountryCode: options.defaultCountryCode ?? process.env.DEFAULT_COUNTRY_CODE ?? '',
  });

  function isAdmin(req) {
    return verifySession(req.headers.cookie, store.getConfig().sessionSecret);
  }

  function isApiAuthorized(req) {
    const key = req.headers['x-api-key'] || extractBearer(req);
    return store.verifyApiKey(key) || isAdmin(req);
  }

  const server = http.createServer(async (req, res) => {
    // Allow CORS for external web apps calling /api/v1/*
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

    try {
      // 1. Web Dashboard
      if (req.method === 'GET' && (pathname === '/' || pathname === '/dashboard')) {
        const html = DASHBOARD_HTML.replace('__APK_DOWNLOAD_URL__', apkDownloadUrl);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // 2. Public Health Endpoint
      if (req.method === 'GET' && pathname === '/health') {
        const stats = store.getStats();
        return sendJson(res, 200, {
          ok: true,
          service: 'opensms-bridge',
          version: '1.0.0',
          ...stats,
        });
      }

      // 3. Android Device Poll (supports both /api/device/poll and /api/sms/device/poll)
      if (
        req.method === 'POST' &&
        (pathname === '/api/device/poll' || pathname === '/api/sms/device/poll')
      ) {
        const token = extractBearer(req);
        const device = store.authenticateDevice(token);
        if (!device) {
          return sendJson(res, 401, {
            ok: false,
            message: 'Invalid or revoked device pairing key',
          });
        }
        const body = await readJsonBody(req);
        const result = store.pollJobsForDevice(device, {
          deviceModel: body.deviceModel,
          simInfo: body.simInfo,
          batteryPct: body.batteryPct,
          maxJobs: body.maxJobs,
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // 4. Android Device Ack (supports both /api/device/ack and /api/sms/device/ack)
      if (
        req.method === 'POST' &&
        (pathname === '/api/device/ack' || pathname === '/api/sms/device/ack')
      ) {
        const token = extractBearer(req);
        const device = store.authenticateDevice(token);
        if (!device) {
          return sendJson(res, 401, {
            ok: false,
            message: 'Invalid or revoked device pairing key',
          });
        }
        const body = await readJsonBody(req);
        const updated = store.ackJobFromDevice(device, {
          jobId: body.jobId,
          status: body.status,
          errorDetail: body.errorDetail,
          simLabel: body.simLabel,
        });
        if (!updated) {
          return sendJson(res, 404, { ok: false, message: 'SMS job not found' });
        }

        const hookTarget = updated.webhookUrl || webhookDefault;
        if (hookTarget) {
          fireWebhook(hookTarget, {
            event: updated.status === 'sent' ? 'sms.sent' : 'sms.failed',
            job: updated,
          });
        }
        return sendJson(res, 200, { ok: true, job: updated });
      }

      // 5. Public Programmatic REST API (/api/v1/*)
      if (pathname.startsWith('/api/v1/')) {
        if (!isApiAuthorized(req)) {
          return sendJson(res, 401, {
            ok: false,
            message: 'Missing or invalid API key. Pass x-api-key or Authorization: Bearer <API_KEY>.',
          });
        }

        if (req.method === 'POST' && pathname === '/api/v1/sms/send') {
          const body = await readJsonBody(req);
          const job = store.enqueueSms({
            to: body.to || body.phone,
            message: body.message,
            tag: body.tag || body.category || 'api',
            webhookUrl: body.webhookUrl || '',
          });
          return sendJson(res, 201, { ok: true, job });
        }

        if (req.method === 'POST' && pathname === '/api/v1/sms/bulk') {
          const body = await readJsonBody(req);
          const recipients = Array.isArray(body.recipients)
            ? body.recipients
            : Array.isArray(body.phones)
              ? body.phones
              : [];
          const result = store.enqueueBulk({
            recipients,
            message: body.message,
            tag: body.tag || body.category || 'bulk',
            webhookUrl: body.webhookUrl || '',
          });
          return sendJson(res, 201, {
            ok: true,
            queued: result.queued.length,
            invalid: result.invalid,
            jobs: result.queued,
          });
        }

        const statusMatch = pathname.match(/^\/api\/v1\/sms\/status\/(\d+)$/);
        if (req.method === 'GET' && statusMatch) {
          const job = store.getJob(statusMatch[1]);
          if (!job) return sendJson(res, 404, { ok: false, message: 'SMS job not found' });
          return sendJson(res, 200, { ok: true, job });
        }

        if (req.method === 'GET' && pathname === '/api/v1/sms/messages') {
          const limit = parsedUrl.searchParams.get('limit') || '50';
          const status = parsedUrl.searchParams.get('status') || '';
          return sendJson(res, 200, {
            ok: true,
            stats: store.getStats(),
            messages: store.listJobs({ limit, status }),
          });
        }

        if (req.method === 'GET' && pathname === '/api/v1/devices') {
          return sendJson(res, 200, {
            ok: true,
            devices: store.listDevices(),
          });
        }

        return sendJson(res, 404, { ok: false, message: 'Unknown API v1 endpoint' });
      }

      // 6. Admin Auth & Dashboard API (/api/admin/*)
      if (req.method === 'POST' && pathname === '/api/admin/login') {
        const body = await readJsonBody(req);
        if (!store.verifyAdminPassword(body.password)) {
          return sendJson(res, 401, { ok: false, message: 'Incorrect admin password' });
        }
        const cookieVal = signSession(store.getConfig().sessionSecret);
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': `${SESSION_COOKIE}=${encodeURIComponent(cookieVal)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
          }
        );
      }

      if (req.method === 'POST' && pathname === '/api/admin/logout') {
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
          }
        );
      }

      if (pathname.startsWith('/api/admin/')) {
        if (!isAdmin(req)) {
          return sendJson(res, 401, { ok: false, message: 'Admin login required' });
        }

        if (req.method === 'GET' && pathname === '/api/admin/overview') {
          return sendJson(res, 200, {
            ok: true,
            stats: store.getStats(),
            devices: store.listDevices(),
            messages: store.listJobs({ limit: 80 }),
            apiKey: store.getConfig().apiKey,
            apkDownloadUrl,
          });
        }

        if (req.method === 'POST' && pathname === '/api/admin/devices') {
          const body = await readJsonBody(req);
          const created = store.createDevice(body.name || 'Android SMS Phone');
          return sendJson(res, 201, { ok: true, ...created });
        }

        const devMatch = pathname.match(/^\/api\/admin\/devices\/(\d+)$/);
        if (req.method === 'DELETE' && devMatch) {
          const revoked = store.revokeDevice(devMatch[1]);
          if (!revoked) return sendJson(res, 404, { ok: false, message: 'Device not found' });
          return sendJson(res, 200, { ok: true, message: 'Device key revoked immediately' });
        }

        const retryMatch = pathname.match(/^\/api\/admin\/messages\/(\d+)\/retry$/);
        if (req.method === 'POST' && retryMatch) {
          const job = store.retryJob(retryMatch[1]);
          if (!job) return sendJson(res, 404, { ok: false, message: 'Message not found' });
          return sendJson(res, 200, { ok: true, job });
        }

        if (req.method === 'POST' && pathname === '/api/admin/api-key/rotate') {
          const apiKey = store.rotateApiKey();
          return sendJson(res, 200, { ok: true, apiKey });
        }

        return sendJson(res, 404, { ok: false, message: 'Unknown admin endpoint' });
      }

      return sendJson(res, 404, { ok: false, message: 'Not found' });
    } catch (err) {
      return sendJson(res, 400, {
        ok: false,
        message: err?.message || 'Request failed',
      });
    }
  });

  return { server, store };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const { server, store } = createServer();
  const cfg = store.getConfig();

  server.listen(port, host, () => {
    console.log('');
    console.log('  ======================================================');
    console.log('   OpenSMS Bridge Server v1.0.0 — Ready');
    console.log('  ======================================================');
    console.log(`   Dashboard : http://localhost:${port}`);
    console.log(`   Health    : http://localhost:${port}/health`);
    if (cfg.generatedAdminPassword) {
      console.log(`   Admin Pass: ${cfg.adminPassword}  (auto-generated; set ADMIN_PASSWORD in .env)`);
    } else {
      console.log('   Admin Pass: [loaded from ADMIN_PASSWORD / store]');
    }
    if (cfg.generatedApiKey) {
      console.log(`   API Key   : ${cfg.apiKey}`);
    } else {
      console.log('   API Key   : [loaded from API_KEY / store]');
    }
    console.log('  ======================================================');
    console.log('');
  });
}

module.exports = { createServer };
