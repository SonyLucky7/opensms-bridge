'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ONLINE_WINDOW_MS = 45_000;
const STALE_CLAIM_MS = 90_000;
const MAX_STORED_JOBS = 2_000;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

function normalizePhone(raw, defaultCountryCode = '') {
  const trimmed = String(raw || '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 16) return '';
  if (trimmed.startsWith('+')) return `+${digits}`;
  const cc = String(defaultCountryCode || '').replace(/\D/g, '');
  if (cc && digits.length === 10) return `+${cc}${digits}`;
  return digits;
}

class BridgeStore {
  constructor(dataDir, opts = {}) {
    this.dataDir = path.resolve(dataDir || path.join(__dirname, '..', 'data'));
    this.storePath = path.join(this.dataDir, 'store.json');
    this.defaultCountryCode = opts.defaultCountryCode || '';
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.state = this._loadOrInit(opts);
    this._save();
  }

  _loadOrInit(opts) {
    let loaded = null;
    if (fs.existsSync(this.storePath)) {
      try {
        loaded = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      } catch {
        loaded = null;
      }
    }

    const config = loaded?.config || {};
    const adminPassword = opts.adminPassword || config.adminPassword || `osb_${crypto.randomBytes(6).toString('hex')}`;
    const apiKey = opts.apiKey || config.apiKey || `osb_live_${crypto.randomBytes(20).toString('hex')}`;
    const sessionSecret = config.sessionSecret || crypto.randomBytes(32).toString('hex');

    return {
      config: {
        adminPassword,
        apiKey,
        sessionSecret,
        generatedAdminPassword: !opts.adminPassword && !config.adminPassword,
        generatedApiKey: !opts.apiKey && !config.apiKey,
      },
      nextDeviceId: Number(loaded?.nextDeviceId || 1),
      nextJobId: Number(loaded?.nextJobId || 1),
      devices: Array.isArray(loaded?.devices) ? loaded.devices : [],
      jobs: Array.isArray(loaded?.jobs) ? loaded.jobs : [],
    };
  }

  _save() {
    if (this.state.jobs.length > MAX_STORED_JOBS) {
      // Keep active queued/claimed jobs + newest completed jobs
      const active = this.state.jobs.filter((j) => j.status === 'queued' || j.status === 'claimed');
      const done = this.state.jobs
        .filter((j) => j.status !== 'queued' && j.status !== 'claimed')
        .slice(-Math.max(200, MAX_STORED_JOBS - active.length));
      this.state.jobs = [...done, ...active].sort((a, b) => a.id - b.id);
    }
    const tmp = `${this.storePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  getConfig() {
    return this.state.config;
  }

  rotateApiKey() {
    const newKey = `osb_live_${crypto.randomBytes(20).toString('hex')}`;
    this.state.config.apiKey = newKey;
    this.state.config.generatedApiKey = false;
    this._save();
    return newKey;
  }

  verifyAdminPassword(candidate) {
    if (!candidate) return false;
    return safeEqualHex(sha256(candidate), sha256(this.state.config.adminPassword));
  }

  verifyApiKey(candidate) {
    if (!candidate) return false;
    return safeEqualHex(sha256(candidate), sha256(this.state.config.apiKey));
  }

  createDevice(name) {
    const cleanName = String(name || 'Android SMS Phone').trim().slice(0, 60) || 'Android SMS Phone';
    const rawToken = `osb_dev_${crypto.randomBytes(24).toString('hex')}`;
    const device = {
      id: this.state.nextDeviceId++,
      name: cleanName,
      tokenHash: sha256(rawToken),
      tokenPrefix: `${rawToken.slice(0, 14)}...`,
      deviceModel: '',
      simInfo: '',
      batteryPct: null,
      sentCount: 0,
      failedCount: 0,
      active: true,
      createdAt: new Date().toISOString(),
      lastSeenAt: null,
    };
    this.state.devices.push(device);
    this._save();
    return {
      device: this._publicDevice(device),
      pairingKey: rawToken,
    };
  }

  revokeDevice(id) {
    const numId = Number(id);
    const dev = this.state.devices.find((d) => d.id === numId);
    if (!dev) return false;
    dev.active = false;
    dev.revokedAt = new Date().toISOString();
    this._save();
    return true;
  }

  deleteDevice(id) {
    const numId = Number(id);
    const idx = this.state.devices.findIndex((d) => d.id === numId);
    if (idx < 0) return false;
    this.state.devices.splice(idx, 1);
    this._save();
    return true;
  }

  authenticateDevice(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const hash = sha256(rawToken.trim());
    return (
      this.state.devices.find((d) => d.active && safeEqualHex(d.tokenHash, hash)) || null
    );
  }

  listDevices() {
    return this.state.devices
      .filter((d) => d.active)
      .sort((a, b) => b.id - a.id)
      .map((d) => this._publicDevice(d));
  }

  _publicDevice(d) {
    const lastMs = d.lastSeenAt ? Date.parse(d.lastSeenAt) : 0;
    const online = d.active && lastMs > 0 && Date.now() - lastMs <= ONLINE_WINDOW_MS;
    return {
      id: d.id,
      name: d.name,
      tokenPrefix: d.tokenPrefix,
      deviceModel: d.deviceModel,
      simInfo: d.simInfo,
      batteryPct: d.batteryPct,
      sentCount: d.sentCount || 0,
      failedCount: d.failedCount || 0,
      online,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
    };
  }

  enqueueSms({ to, message, tag = 'api', webhookUrl = '' }) {
    const phone = normalizePhone(to, this.defaultCountryCode);
    const cleanMsg = String(message || '').trim();
    if (!phone) throw new Error('Invalid recipient phone number');
    if (!cleanMsg) throw new Error('SMS message cannot be empty');
    if (cleanMsg.length > 1600) throw new Error('SMS message exceeds 1600 character limit');

    const job = {
      id: this.state.nextJobId++,
      phone,
      message: cleanMsg,
      tag: String(tag || 'api').trim().slice(0, 32) || 'api',
      webhookUrl: String(webhookUrl || '').trim().slice(0, 500),
      status: 'queued',
      deviceId: null,
      deviceName: '',
      simLabel: '',
      errorDetail: '',
      attempts: 0,
      createdAt: new Date().toISOString(),
      claimedAt: null,
      completedAt: null,
    };
    this.state.jobs.push(job);
    this._save();
    return this._publicJob(job);
  }

  enqueueBulk({ recipients, message, tag = 'bulk', webhookUrl = '' }) {
    if (!Array.isArray(recipients) || recipients.length === 0) {
      throw new Error('recipients must be a non-empty array');
    }
    if (recipients.length > 500) {
      throw new Error('Maximum 500 recipients per bulk request');
    }
    const cleanMsg = String(message || '').trim();
    if (!cleanMsg) throw new Error('SMS message cannot be empty');
    if (cleanMsg.length > 1600) throw new Error('SMS message exceeds 1600 character limit');

    const seen = new Set();
    const queued = [];
    const invalid = [];

    for (const raw of recipients) {
      const phone = normalizePhone(raw, this.defaultCountryCode);
      if (!phone) {
        invalid.push(String(raw));
        continue;
      }
      if (seen.has(phone)) continue;
      seen.add(phone);

      const job = {
        id: this.state.nextJobId++,
        phone,
        message: cleanMsg,
        tag: String(tag || 'bulk').trim().slice(0, 32) || 'bulk',
        webhookUrl: String(webhookUrl || '').trim().slice(0, 500),
        status: 'queued',
        deviceId: null,
        deviceName: '',
        simLabel: '',
        errorDetail: '',
        attempts: 0,
        createdAt: new Date().toISOString(),
        claimedAt: null,
        completedAt: null,
      };
      this.state.jobs.push(job);
      queued.push(this._publicJob(job));
    }

    if (queued.length > 0) this._save();
    return { queued, invalid };
  }

  retryJob(jobId) {
    const id = Number(jobId);
    const job = this.state.jobs.find((j) => j.id === id);
    if (!job) return null;
    if (job.status !== 'failed') return this._publicJob(job);
    job.status = 'queued';
    job.errorDetail = '';
    job.claimedAt = null;
    job.completedAt = null;
    this._save();
    return this._publicJob(job);
  }

  pollJobsForDevice(device, { deviceModel = '', simInfo = '', batteryPct = null, maxJobs = 3 } = {}) {
    const now = Date.now();
    device.lastSeenAt = new Date(now).toISOString();
    if (deviceModel) device.deviceModel = String(deviceModel).slice(0, 80);
    if (simInfo) device.simInfo = String(simInfo).slice(0, 80);
    if (typeof batteryPct === 'number' && batteryPct >= 0 && batteryPct <= 100) {
      device.batteryPct = Math.round(batteryPct);
    }

    // Recover stale claimed jobs if a phone dropped offline mid-dispatch
    for (const job of this.state.jobs) {
      if (job.status === 'claimed' && job.claimedAt) {
        if (now - Date.parse(job.claimedAt) > STALE_CLAIM_MS) {
          if ((job.attempts || 0) >= 3) {
            job.status = 'failed';
            job.errorDetail = 'Timed out waiting for device acknowledgement after 3 attempts';
            job.completedAt = new Date(now).toISOString();
          } else {
            job.status = 'queued';
            job.claimedAt = null;
          }
        }
      }
    }

    const limit = Math.max(1, Math.min(5, Number(maxJobs) || 3));
    const claimed = [];
    for (const job of this.state.jobs) {
      if (claimed.length >= limit) break;
      if (job.status === 'queued') {
        job.status = 'claimed';
        job.deviceId = device.id;
        job.deviceName = device.name;
        job.attempts = (job.attempts || 0) + 1;
        job.claimedAt = new Date(now).toISOString();
        claimed.push({
          id: job.id,
          phone: job.phone,
          message: job.message,
          tag: job.tag,
          category: job.tag,
        });
      }
    }

    this._save();
    return {
      deviceName: device.name,
      jobs: claimed,
    };
  }

  ackJobFromDevice(device, { jobId, status, errorDetail = '', simLabel = '' }) {
    const id = Number(jobId);
    const job = this.state.jobs.find((j) => j.id === id);
    if (!job) return null;

    const okSent = String(status).toLowerCase() === 'sent';
    job.status = okSent ? 'sent' : 'failed';
    job.deviceId = device.id;
    job.deviceName = device.name;
    job.simLabel = String(simLabel || device.simInfo || '').slice(0, 60);
    job.errorDetail = okSent ? '' : String(errorDetail || 'Carrier send failed').slice(0, 240);
    job.completedAt = new Date().toISOString();

    device.lastSeenAt = job.completedAt;
    if (okSent) {
      device.sentCount = (device.sentCount || 0) + 1;
    } else {
      device.failedCount = (device.failedCount || 0) + 1;
    }

    this._save();
    return this._publicJob(job);
  }

  getJob(jobId) {
    const id = Number(jobId);
    const job = this.state.jobs.find((j) => j.id === id);
    return job ? this._publicJob(job) : null;
  }

  listJobs({ limit = 50, status = '' } = {}) {
    const max = Math.max(1, Math.min(200, Number(limit) || 50));
    const filter = String(status || '').trim().toLowerCase();
    let list = this.state.jobs;
    if (filter && ['queued', 'claimed', 'sent', 'failed'].includes(filter)) {
      list = list.filter((j) => j.status === filter);
    }
    return list
      .slice(-max)
      .reverse()
      .map((j) => this._publicJob(j));
  }

  getStats() {
    const devices = this.listDevices();
    const counts = { queued: 0, claimed: 0, sent: 0, failed: 0 };
    for (const j of this.state.jobs) {
      if (counts[j.status] !== undefined) counts[j.status]++;
    }
    return {
      totalDevices: devices.length,
      onlineDevices: devices.filter((d) => d.online).length,
      ...counts,
      totalMessages: this.state.jobs.length,
    };
  }

  _publicJob(j) {
    return {
      id: j.id,
      to: j.phone,
      phone: j.phone,
      message: j.message,
      tag: j.tag,
      status: j.status,
      deviceId: j.deviceId,
      deviceName: j.deviceName,
      simLabel: j.simLabel,
      errorDetail: j.errorDetail,
      attempts: j.attempts,
      webhookUrl: j.webhookUrl || '',
      createdAt: j.createdAt,
      claimedAt: j.claimedAt,
      completedAt: j.completedAt,
    };
  }
}

module.exports = { BridgeStore, normalizePhone };
