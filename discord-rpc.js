// Built-in Discord Rich Presence (IPC over local pipe/socket, zero external dependencies).
const net = require('net');
const path = require('path');

// Optional baked-in Discord Application ID (overridden by config.json or DISCORD_APP_ID env).
const DEFAULT_APP_ID = process.env.DISCORD_APP_ID || '';

const SOURCE = {
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  audius: 'Audius',
  archive: 'Internet Archive',
  radio: 'Radio',
};

function pipePaths() {
  if (process.platform === 'win32') {
    return Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`);
  }
  const bases = [process.env.XDG_RUNTIME_DIR, process.env.TMPDIR, process.env.TMP, process.env.TEMP, '/tmp'].filter(Boolean);
  const subs = ['', 'app/com.discordapp.Discord/', 'snap.discord/', '.flatpak/dev.vencord.Vesktop/xdg-run/'];
  return bases.flatMap((b) => subs.flatMap((s) => Array.from({ length: 10 }, (_, i) => path.join(b, s, `discord-ipc-${i}`))));
}

function tryConnect(pipePath) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(pipePath);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}

function frame(op, obj) {
  const json = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

const pad = (s) => {
  const str = String(s || '').slice(0, 128);
  return str.length < 2 ? (str + '  ').slice(0, 2) : str;
};

function createDiscordRpc(initialAppId = '') {
  let appId = String(initialAppId || DEFAULT_APP_ID || '').trim();
  let sock = null;
  let connecting = false;
  let ready = false;
  let useType = true;
  let username = '';
  let lastError = '';
  let lastActivity = undefined;
  let now = { playing: false };
  let stopped = false;

  function activityFor(n) {
    if (!n || !n.playing || !n.title) return null;
    const elapsed = Math.max(0, (n.position || 0) + (Date.now() - (n.at || Date.now())) / 1000);
    const start = Math.round(Date.now() - elapsed * 1000);
    const end = !n.live && n.duration > 0 ? Math.round(start + n.duration * 1000) : undefined;
    if (end && Date.now() > end + 20000) return null;
    const a = {
      details: pad(n.title),
      state: pad(`by ${n.artist || 'Unknown artist'}`),
      timestamps: end ? { start, end } : { start },
      assets: { large_text: pad(`Sourcetify · ${SOURCE[n.source] || 'music'}`) },
      instance: false,
    };
    if (/^https:\/\//.test(n.thumb || '')) a.assets.large_image = n.thumb;
    if (/^https:\/\//.test(n.link || '')) {
      a.buttons = [{ label: pad(`Listen on ${SOURCE[n.source] || 'the web'}`).slice(0, 32), url: n.link }];
    }
    if (useType) a.type = 2; // "Listening to"
    return a;
  }

  function sendActivity(force = false) {
    if (!ready || !sock) return;
    const activity = activityFor(now);
    const key = JSON.stringify(activity);
    if (!force && key === lastActivity) return;
    lastActivity = key;
    try {
      sock.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: Math.random().toString(36).slice(2) }));
    } catch { /* socket closing */ }
  }

  function disconnect() {
    if (ready && sock) {
      try {
        sock.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: null }, nonce: Math.random().toString(36).slice(2) }));
      } catch { /* ignore */ }
    }
    ready = false;
    username = '';
    lastActivity = undefined;
    if (sock) {
      try { sock.destroy(); } catch { /* ignore */ }
      sock = null;
    }
  }

  function onMessage(op, msg) {
    if (op === 3) {
      try { sock?.write(frame(4, msg)); } catch { /* ignore */ }
      return;
    }
    if (op === 2) {
      lastError = msg.message || `Discord closed (${msg.code || 'unknown'})`;
      disconnect();
      return;
    }
    if (msg.evt === 'READY') {
      ready = true;
      lastError = '';
      username = msg.data?.user?.username || '';
      lastActivity = undefined;
      sendActivity(true);
    } else if (msg.evt === 'ERROR') {
      if (useType) {
        useType = false;
        lastActivity = undefined;
        sendActivity(true);
      } else {
        lastError = msg.data?.message || 'Discord rejected the activity';
      }
    }
  }

  async function ensureConnected() {
    if (stopped || !appId || sock || connecting) return;
    connecting = true;
    try {
      let s = null;
      for (const p of pipePaths()) {
        try { s = await tryConnect(p); break; } catch { /* try next pipe */ }
      }
      if (!s) {
        lastError = 'Discord is not running';
        return;
      }
      if (stopped) { s.destroy(); return; }
      sock = s;
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 8) {
          const op = buf.readInt32LE(0);
          const len = buf.readInt32LE(4);
          if (buf.length < 8 + len) break;
          const payload = buf.subarray(8, 8 + len).toString() || '{}';
          buf = buf.subarray(8 + len);
          try { onMessage(op, JSON.parse(payload)); } catch { /* ignore malformed frame */ }
        }
      });
      sock.on('close', () => {
        ready = false;
        username = '';
        sock = null;
      });
      sock.on('error', () => {});
      sock.write(frame(0, { v: 1, client_id: appId }));
    } finally {
      connecting = false;
    }
  }

  const timer = setInterval(() => {
    ensureConnected();
    if (ready) sendActivity(false);
  }, 10000);
  timer.unref();

  if (appId) ensureConnected();

  return {
    setAppId(nextId) {
      appId = String(nextId || DEFAULT_APP_ID || '').trim();
      useType = true;
      lastError = '';
      disconnect();
      if (appId) ensureConnected();
    },
    setNow(nextNow) {
      now = nextNow || { playing: false };
      sendActivity(true);
    },
    getStatus() {
      return {
        configured: !!appId,
        appId,
        connected: ready,
        username,
        error: appId ? lastError : '',
      };
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      disconnect();
    },
  };
}

module.exports = { createDiscordRpc, DEFAULT_APP_ID };
