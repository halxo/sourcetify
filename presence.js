#!/usr/bin/env node
// Sourcetify → Discord status helper (no dependencies, Node 18+).
// Run it on the computer where the Discord app is open. It asks your Sourcetify server every few
// seconds what you're playing (on any device) and shows it on your Discord profile.
//
// First time:   node presence.js --server http://YOUR-SERVER:4810 --key YOUR_KEY --app YOUR_DISCORD_APP_ID
// After that:   node presence.js            (settings are saved in presence-config.json next to this file)
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, 'presence-config.json');
const SOURCE = { youtube: 'YouTube', soundcloud: 'SoundCloud', audius: 'Audius', archive: 'Internet Archive', radio: 'Radio' };

/* ---------- settings ---------- */
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* first run */ }
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const k = argv[i].replace(/^--/, ''), v = argv[i + 1];
  if (['server', 'key', 'app'].includes(k) && v) cfg[k] = v;
}
if (!cfg.server || !cfg.key || !cfg.app) {
  console.log('Usage: node presence.js --server http://YOUR-SERVER:4810 --key YOUR_KEY --app YOUR_DISCORD_APP_ID');
  process.exit(1);
}
cfg.server = cfg.server.replace(/\/+$/, '');
fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));

/* ---------- Discord local connection (IPC) ---------- */
function pipePaths() {
  if (process.platform === 'win32') return Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`);
  const bases = [process.env.XDG_RUNTIME_DIR, process.env.TMPDIR, process.env.TMP, process.env.TEMP, '/tmp'].filter(Boolean);
  const subs = ['', 'app/com.discordapp.Discord/', 'snap.discord/', '.flatpak/dev.vencord.Vesktop/xdg-run/'];
  return bases.flatMap((b) => subs.flatMap((s) => Array.from({ length: 10 }, (_, i) => path.join(b, s, `discord-ipc-${i}`))));
}
function tryConnect(p) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(p);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}
const frame = (op, obj) => {
  const json = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0); head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
};

let sock = null, ready = false, useType = true, lastActivity = null;
async function connectDiscord() {
  for (const p of pipePaths()) {
    try { sock = await tryConnect(p); break; } catch { /* try next */ }
  }
  if (!sock) throw new Error('Discord is not running');
  let buf = Buffer.alloc(0);
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const op = buf.readInt32LE(0), len = buf.readInt32LE(4);
      if (buf.length < 8 + len) break;
      const msg = JSON.parse(buf.subarray(8, 8 + len).toString() || '{}');
      buf = buf.subarray(8 + len);
      onMessage(op, msg);
    }
  });
  sock.on('close', () => {
    if (ready) console.log('Lost connection to Discord. Retrying…');
    ready = false; sock = null;
  });
  sock.on('error', () => {});
  sock.write(frame(0, { v: 1, client_id: String(cfg.app) }));
}
function onMessage(op, msg) {
  if (op === 3) { sock.write(frame(4, msg)); return; } // ping → pong
  if (op === 2) { console.log('Discord closed the connection:', msg.message || msg.code); return; }
  if (msg.evt === 'READY') {
    ready = true;
    console.log(`Connected to Discord as ${msg.data?.user?.username || 'you'}.`);
    lastActivity = undefined; // re-send whatever is playing
    tick(true);
  } else if (msg.evt === 'ERROR' && useType) {
    // older Discord versions don't accept "Listening to": fall back to a plain status
    useType = false;
    lastActivity = undefined;
    tick(true);
  }
}
function setActivity(activity) {
  if (!ready) return;
  const key = JSON.stringify(activity);
  if (key === lastActivity) return;
  lastActivity = key;
  sock.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: Math.random().toString(36).slice(2) }));
}

/* ---------- what's playing ---------- */
const pad = (s) => { s = String(s || '').slice(0, 128); return s.length < 2 ? (s + '  ').slice(0, 2) : s; };
let now = { playing: false, v: 0 }, shown = '';
function activityFor(n) {
  if (!n || !n.playing || !n.title) return null;
  const elapsed = n.position + (Date.now() - n.at) / 1000;
  const start = Math.round(Date.now() - elapsed * 1000);
  const end = n.duration ? Math.round(start + n.duration * 1000) : undefined;
  if (end && Date.now() > end + 20000) return null; // song should have ended and nothing new came: the app was closed
  const a = {
    details: pad(n.title),
    state: pad(`by ${n.artist}`),
    timestamps: end ? { start, end } : { start },
    assets: { large_text: pad(`Sourcetify · ${SOURCE[n.source] || 'music'}`) },
    instance: false,
  };
  if (/^https:\/\//.test(n.thumb || '')) a.assets.large_image = n.thumb;
  if (/^https:\/\//.test(n.link || '')) a.buttons = [{ label: pad(`Listen on ${SOURCE[n.source] || 'the web'}`).slice(0, 32), url: n.link }];
  if (useType) a.type = 2; // "Listening to"
  return a;
}
async function poll() {
  try {
    const r = await fetch(`${cfg.server}/api/now?v=${now.v}`, { headers: { 'x-sourcetify-key': cfg.key }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) { console.log('Your Sourcetify key was rejected. Check --key.'); return 60000; }
    if (r.status === 429) return 60000;
    if (r.status === 200) now = await r.json();
  } catch (e) {
    if (!poll.warned) { console.log(`Can't reach ${cfg.server} (${e.cause?.code || e.message}). Retrying…`); poll.warned = true; }
    return 15000;
  }
  poll.warned = false;
  return 5000;
}
function tick(force) {
  const a = activityFor(now);
  const label = a ? `${now.title} — ${now.artist}` : '';
  if (label !== shown || force) {
    console.log(a ? `Showing: ${label}` : 'Nothing playing: status cleared.');
    shown = label;
  }
  setActivity(a);
}

(async function main() {
  console.log(`Sourcetify Discord status: watching ${cfg.server}`);
  // keep Discord connected
  (async function keepDiscord() {
    if (!sock) {
      try { await connectDiscord(); } catch (e) { if (!keepDiscord.warned) { console.log(`${e.message}. Waiting for it…`); keepDiscord.warned = true; } }
    }
    setTimeout(keepDiscord, 15000);
  })();
  // ask the server what's playing
  (async function loop() {
    const wait = await poll();
    tick();
    setTimeout(loop, wait);
  })();
})();

process.on('SIGINT', () => { if (ready) setActivity(null); setTimeout(() => process.exit(0), 200); });
