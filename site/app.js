'use strict';

// Mobile navigation toggle
const navToggle = document.getElementById('navToggle');
const navLinks = document.getElementById('navLinks');
if (navToggle && navLinks) {
  navToggle.addEventListener('click', () => {
    const isOpen = navLinks.classList.toggle('open');
    navToggle.setAttribute('aria-expanded', String(isOpen));
  });
  navLinks.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      navLinks.classList.remove('open');
      navToggle.setAttribute('aria-expanded', 'false');
    });
  });
}

// Interactive REST API Code Tabs
const CODE_SNIPPETS = {
  curl: `curl -X POST "https://your-server.com/api/v1/sms/send" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: osb_live_your_api_key" \\
  -d '{
    "to": "+919876543210",
    "message": "Your verification code is 482910.",
    "tag": "otp"
  }'`,

  js: `const response = await fetch("https://your-server.com/api/v1/sms/send", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-api-key": process.env.OPENSMS_API_KEY,
  },
  body: JSON.stringify({
    to: "+919876543210",
    message: "Your appointment is confirmed for 10:30 AM.",
    tag: "reminder",
  }),
});

const { job } = await response.json();
console.log("Queued SMS job #" + job.id);`,

  python: `import requests

res = requests.post(
    "https://your-server.com/api/v1/sms/send",
    headers={"x-api-key": "osb_live_your_api_key"},
    json={
        "to": "+14155551234",
        "message": "Order #2041 has shipped!",
        "tag": "shipping",
    },
    timeout=10,
)
print(res.json())`,

  php: `<?php
$ch = curl_init("https://your-server.com/api/v1/sms/send");
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        "Content-Type: application/json",
        "x-api-key: osb_live_your_api_key",
    ],
    CURLOPT_POSTFIELDS => json_encode([
        "to" => "+919876543210",
        "message" => "Payment received. Thank you!",
        "tag" => "billing",
    ]),
]);
$response = curl_exec($ch);
curl_close($ch);`,

  protocol: `// Connect the Android APK directly to YOUR own backend (2 endpoints):

// 1) POST /api/device/poll  (Authorization: Bearer osb_dev_...)
// Return pending SMS jobs from your database:
{
  "ok": true,
  "deviceName": "Office Phone",
  "jobs": [
    { "id": 101, "phone": "+919876543210", "message": "Hello!", "tag": "otp" }
  ]
}

// 2) POST /api/device/ack   (Authorization: Bearer osb_dev_...)
// Android sends back carrier confirmation:
{
  "jobId": 101,
  "status": "sent",
  "simLabel": "SIM 1: Jio 5G",
  "errorDetail": ""
}`,
};

const apiCodeBlock = document.getElementById('apiCodeBlock');
const copyCodeBtn = document.getElementById('copyCodeBtn');
let activeLang = 'curl';

function renderCode(lang) {
  activeLang = lang;
  apiCodeBlock.textContent = CODE_SNIPPETS[lang] || CODE_SNIPPETS.curl;
  document.querySelectorAll('.code-tab').forEach((btn) => {
    const selected = btn.dataset.lang === lang;
    btn.classList.toggle('active', selected);
    btn.setAttribute('aria-selected', String(selected));
  });
}

document.querySelectorAll('.code-tab').forEach((btn) => {
  btn.addEventListener('click', () => renderCode(btn.dataset.lang));
});

copyCodeBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(CODE_SNIPPETS[activeLang]);
    copyCodeBtn.textContent = 'Copied';
    setTimeout(() => {
      copyCodeBtn.textContent = 'Copy';
    }, 1500);
  } catch {
    copyCodeBtn.textContent = 'Select text';
  }
});

renderCode('curl');

// Deploy command switcher
const DEPLOY_CMDS = {
  node: `git clone https://github.com/SonyLucky7/opensms-bridge.git
cd opensms-bridge/server
node src/index.js
# Dashboard opens at http://localhost:3000`,

  docker: `git clone https://github.com/SonyLucky7/opensms-bridge.git
cd opensms-bridge
ADMIN_PASSWORD=choose-a-strong-password docker compose up -d`,

  render: `# 1. Fork https://github.com/SonyLucky7/opensms-bridge
# 2. On Render.com -> New -> Blueprint -> select your fork
# 3. Render reads render.yaml automatically and exposes HTTPS`,
};

const deployCmdBlock = document.getElementById('deployCmdBlock');
const copyDeployBtn = document.getElementById('copyDeployBtn');
let activeDeploy = 'node';

function renderDeploy(mode) {
  activeDeploy = mode;
  deployCmdBlock.textContent = DEPLOY_CMDS[mode] || DEPLOY_CMDS.node;
  document.querySelectorAll('.deploy-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.deploy === mode);
  });
}

document.querySelectorAll('.deploy-tab').forEach((btn) => {
  btn.addEventListener('click', () => renderDeploy(btn.dataset.deploy));
});

copyDeployBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(DEPLOY_CMDS[activeDeploy]);
    copyDeployBtn.textContent = 'Copied';
    setTimeout(() => {
      copyDeployBtn.textContent = 'Copy';
    }, 1500);
  } catch {
    copyDeployBtn.textContent = 'Select text';
  }
});

renderDeploy('node');

// Interactive SMS Flow Dry-Run Simulator
const btnSimulate = document.getElementById('btnSimulate');
const simConsole = document.getElementById('simConsole');
const nodes = [1, 2, 3, 4].map((n) => document.getElementById('node' + n));
const arrows = [1, 2, 3].map((n) => document.getElementById('arrow' + n));
let simRunning = false;
let simJobId = 1042;

function escapeHtml(text) {
  return String(text || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

function resetPipeline() {
  nodes.forEach((n) => n.classList.remove('active', 'done'));
  arrows.forEach((a) => a.classList.remove('lit'));
}

function appendConsole(lineHtml) {
  const row = document.createElement('div');
  row.innerHTML = lineHtml;
  simConsole.appendChild(row);
}

btnSimulate.addEventListener('click', async () => {
  if (simRunning) return;
  simRunning = true;
  btnSimulate.disabled = true;
  btnSimulate.textContent = 'Simulating...';

  const phone = (document.getElementById('simPhone').value || '+919876543210').trim();
  const message = (document.getElementById('simMessage').value || 'Test SMS').trim();
  const sim = document.getElementById('simSlot').value;
  const id = simJobId++;

  resetPipeline();
  simConsole.innerHTML = '';

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Step 1: API Send
  nodes[0].classList.add('active');
  appendConsole(`<span class="dim">[0.00s]</span> POST /api/v1/sms/send -> {"to":"${escapeHtml(phone)}","message":"${escapeHtml(message.slice(0, 48))}"}`);
  await wait(480);

  // Step 2: Queue stored
  nodes[0].classList.replace('active', 'done');
  arrows[0].classList.add('lit');
  nodes[1].classList.add('active');
  appendConsole(`<span class="dim">[0.12s]</span> <span class="ok">201 Created</span> -> {"ok":true,"job":{"id":${id},"status":"queued"}}`);
  await wait(550);

  // Step 3: Android Phone Polls
  nodes[1].classList.replace('active', 'done');
  arrows[1].classList.add('lit');
  nodes[2].classList.add('active');
  appendConsole(`<span class="dim">[0.85s]</span> POST /api/device/poll (Bearer osb_dev_...) -> claimed job #${id} on ${escapeHtml(sim)}`);
  await wait(650);

  // Step 4: Carrier SmsManager Dispatched + Ack
  nodes[2].classList.replace('active', 'done');
  arrows[2].classList.add('lit');
  nodes[3].classList.add('active');
  appendConsole(`<span class="dim">[1.54s]</span> <span class="ok">POST /api/device/ack -> {"jobId":${id},"status":"sent","simLabel":"${escapeHtml(sim)}"}</span>`);
  await wait(350);
  nodes[3].classList.replace('active', 'done');

  simRunning = false;
  btnSimulate.disabled = false;
  btnSimulate.textContent = 'Simulate Send';
});
