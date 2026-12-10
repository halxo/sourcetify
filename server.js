// Sourcetify server — no dependencies, built to run on a Raspberry Pi 3B+.
// The server never carries audio: songs stream straight from YouTube / SoundCloud / Audius / Internet Archive / Radio
// to each listener. It only answers small JSON requests (search, playlists, lyrics) and serves the app.
//
//   node server.js                     start the server
//   node server.js add-user <name>     create a user and print their key
//   node server.js reset-key <name>    give a user a new key (the old one stops working)
//   node server.js remove-user <name>  delete a user (their library file is kept)
//   node server.js users               list users
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const USERS_DIR = path.join(DATA_DIR, 'users');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const API_KEY = process.env.YOUTUBE_API_KEY || ''; // optional: official YouTube Data API for search

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};
const YT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: 'CONSENT=YES+cb; SOCS=CAI',
};
const UA = { 'User-Agent': 'Sourcetify/1.0 (personal music player)' };

/* ---------------- Config & users ---------------- */
fs.mkdirSync(USERS_DIR, { recursive: true });
const hashKey = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
const newKey = () => crypto.randomBytes(18).toString('base64url'); // 24 characters
const safeName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);

let config = { port: 4810, upnp: true, users: {} };
let configMtime = 0;
function loadConfig() {
  try {
    const st = fs.statSync(CONFIG_FILE);
    if (st.mtimeMs !== configMtime) { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; configMtime = st.mtimeMs; }
  } catch { /* first run */ }
  return config;
}
function saveConfig() {
  fs.writeFileSync(CONFIG_FILE + '.tmp', JSON.stringify(config, null, 2));
  fs.renameSync(CONFIG_FILE + '.tmp', CONFIG_FILE);
  configMtime = fs.statSync(CONFIG_FILE).mtimeMs;
}
function addUser(name) {
  const key = newKey();
  config.users[name] = { keyHash: hashKey(key), created: new Date().toISOString() };
  saveConfig();
  return key;
}
loadConfig();

// command line user management (only when server.js is run directly)
if (require.main === module) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd) {
    const name = safeName(arg);
    if (cmd === 'users') {
      const names = Object.keys(config.users);
      console.log(names.length ? names.map((n) => `  ${n}  (since ${config.users[n].created?.slice(0, 10)})`).join('\n') : 'No users yet.');
    } else if ((cmd === 'add-user' || cmd === 'reset-key') && name) {
      if (cmd === 'add-user' && config.users[name]) { console.log(`"${name}" already exists. Use reset-key to give them a new key.`); process.exit(1); }
      if (cmd === 'reset-key' && !config.users[name]) { console.log(`No user called "${name}".`); process.exit(1); }
      console.log(`Key for ${name}:\n\n  ${addUser(name)}\n\nGive this to them; it is not shown again.`);
    } else if (cmd === 'remove-user' && name) {
      delete config.users[name]; saveConfig(); console.log(`Removed ${name}.`);
    } else {
      console.log('Usage: node server.js [users | add-user <name> | reset-key <name> | remove-user <name>]');
    }
    process.exit(0);
  }
}

// first run: create the owner account (and move an existing single-user library over)
if (!Object.keys(config.users).length) {
  const key = addUser('owner');
  const old = path.join(DATA_DIR, 'library.json');
  if (fs.existsSync(old)) fs.renameSync(old, path.join(USERS_DIR, 'owner.json'));
  fs.writeFileSync(path.join(DATA_DIR, 'owner-key.txt'), `Your Sourcetify key (user "owner"):\n\n${key}\n\nOnly needed if you set "requireKey": true in data/config.json.\n`);
  console.log('\n  First run: created user "owner". Keys are off by default; set "requireKey": true in data/config.json to require them.\n');
}

const PORT = Number(process.env.PORT) || config.port || 4810;
const HOST = process.env.HOST || '0.0.0.0';
let activePort = PORT;
let activeDesktopToken = '';
let activeDiscordRpc = null;
let upnpMod = null;

function isLoopback(req) {
  const ip = req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}
function isDesktopReq(req) {
  const tok = req.headers['x-sourcetify-desktop'];
  if (!activeDesktopToken || !tok || !isLoopback(req)) return false;
  const a = Buffer.from(activeDesktopToken, 'utf8'), b = Buffer.from(String(tok), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function userFromKey(key) {
  if (!key) return null;
  const h = hashKey(key);
  const users = loadConfig().users;
  for (const name in users) {
    const a = Buffer.from(users[name].keyHash, 'hex'), b = Buffer.from(h, 'hex');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return name;
  }
  return null;
}
function keyFromReq(req) {
  const m = /(?:^|;\s*)st_key=([^;]+)/.exec(req.headers.cookie || '');
  return (m && decodeURIComponent(m[1])) || req.headers['x-sourcetify-key'] || '';
}

// slow down key guessing: 10 wrong keys in 10 minutes locks that address out for 15 minutes
const failures = new Map();
const clientIp = (req) => req.socket.remoteAddress || '';
function lockedOut(ip) { const f = failures.get(ip); return f && f.until > Date.now(); }
function noteFailure(ip) {
  const now = Date.now();
  const f = failures.get(ip) || { n: 0, first: now, until: 0 };
  if (now - f.first > 10 * 60e3) { f.n = 0; f.first = now; }
  if (++f.n >= 10) f.until = now + 15 * 60e3;
  failures.set(ip, f);
}
setInterval(() => { const now = Date.now(); for (const [ip, f] of failures) if (f.until < now && now - f.first > 10 * 60e3) failures.delete(ip); }, 10 * 60e3).unref();

/* ---------------- Libraries (one file per user) ---------------- */
const emptyLibrary = () => ({ liked: [], playlists: [], recent: [] });
const libFile = (user) => path.join(USERS_DIR, safeName(user) + '.json');
function readLibrary(user) {
  try { return JSON.parse(fs.readFileSync(libFile(user), 'utf8')); } catch { return emptyLibrary(); }
}
function writeLibrary(user, lib) {
  const f = libFile(user);
  fs.writeFileSync(f + '.tmp', JSON.stringify(lib));
  fs.renameSync(f + '.tmp', f);
}

/* ---------------- Now playing (for the Discord status helper) ---------------- */
const nowPlaying = new Map(); // user -> { ...track, playing, position, at, v }
const helperSeen = new Map(); // user -> time the Discord helper last checked in
let nowVersion = 0;
const clip = (s, n = 128) => String(s ?? '').slice(0, n);

/* ---------------- Helpers ---------------- */
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
const parseDuration = (t) => (t ? t.split(':').map(Number).reduce((a, n) => a * 60 + n, 0) : 0);
const isoDuration = (iso) => {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || '');
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
};
const textOf = (t) => (t ? t.simpleText || t.content || (t.runs || []).map((r) => r.text).join('') : '');
function findAll(node, key, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) findAll(n, key, out); return out; }
  if (node[key]) { out.push(node[key]); return out; }
  for (const k in node) findAll(node[k], key, out);
  return out;
}
const dedupe = (arr) => { const s = new Set(); return arr.filter((v) => v && !s.has(v.id) && s.add(v.id)); };

// small result cache: repeated searches/radios cost the Pi nothing
const cache = new Map();
const pending = new Map();
async function cached(key, ms, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value;
  if (pending.has(key)) return pending.get(key); // same request already running: share it
  const p = fn().then((value) => {
    cache.delete(key);
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return value;
  }).finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

// at most 3 outside requests at once, each with a timeout, so the Pi never piles up work
let active = 0;
const waiting = [];
async function xfetch(url, opts = {}) {
  while (active >= 3) await new Promise((r) => waiting.push(r));
  active++;
  try { return await fetch(url, { ...opts, signal: AbortSignal.timeout(12000) }); }
  finally { active--; waiting.shift()?.(); }
}

async function ytData(url) {
  const r = await xfetch(url, { headers: YT_HEADERS });
  if (!r.ok) throw new Error('YouTube returned ' + r.status);
  const html = await r.text();
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s) || html.match(/ytInitialData"\] = (\{.*?\});/s);
  if (!m) throw new Error('Could not read the YouTube page');
  return JSON.parse(m[1]);
}

/* ---------------- Title cleanup ---------------- */
const JUNK = /\b(official|video|audio|lyrics?|visuali[sz]er|music\s*video|m\/?v|hd|hq|4k|8k|1080p?|720p?|explicit|clean|colou?r\s*coded|performance|audio\s*only|full\s*album|out\s*now|premiere|animated|letra|legendado|tradu[cç][aã]o|with\s+lyrics)\b/i;
const KEEP = /\b(remix|live|acoustic|version|edit|mix|cover|feat\.?|ft\.?|with|unplugged|demo|instrumental|remaster(ed)?|sped|slowed|reverb|session)\b/i;
const normalize = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

function cleanChannel(ch) {
  return String(ch || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s+(official|music|official\s+channel|tv)$/i, '')
    .trim();
}

function cleanTrack(raw, channel) {
  const topic = /\s-\sTopic$/i.test(channel || '');
  let artist = cleanChannel(channel);
  let title = String(raw || '');
  title = title.replace(/\p{Extended_Pictographic}|️/gu, ''); // emoji
  // drop bracketed junk like (Official Music Video) [HD] 【MV】 but keep (feat. X), (Remix), (Live)...
  // mixed brackets like "(Remix / Lyric Video)" keep only the useful part: "(Remix)"
  title = title.replace(/\s*[(\[【「]([^)\]】」]*)[)\]】」]/g, (m, inner) => {
    const parts = inner.split(/\s*[\/,|•]\s*/).filter((p) => {
      const officialJunk = /official|lyric|visuali[sz]er|video|audio/i.test(p) && !/remix|live|feat|ft\.|acoustic/i.test(p);
      return !(JUNK.test(p) && (!KEEP.test(p) || officialJunk));
    });
    if (!parts.length) return '';
    return parts.length === inner.split(/\s*[\/,|•]\s*/).length ? m : ` (${parts.join(' / ')})`;
  });
  title = title.replace(/\s*[|｜]\s*.*$/, ''); // "Song | Official Video"
  title = title.replace(/\s+[-–—]?\s*(official\s+(music\s+)?(video|audio|visuali[sz]er)|lyric\s+video|lyrics?|audio)\s*$/i, '');
  // "Artist - Title" (skip for auto-generated "Topic" channels, whose titles are just the song)
  const m = title.match(/^(.+?)\s+[-–—~]\s+(.+)$/);
  if (m && !topic) {
    const [left, right] = [m[1].trim(), m[2].trim()];
    const leftIsArtist = normalize(left).includes(normalize(artist)) || normalize(artist).includes(normalize(left)) || !/^(remaster|live|version|mix|edit)/i.test(right);
    if (leftIsArtist) { artist = left; title = right; }
  }
  title = title.replace(/^["“'‘](.+)["”'’]$/, '$1').replace(/\s{2,}/g, ' ').trim();
  return { title: title || raw, artist: artist || cleanChannel(channel) || 'Unknown artist' };
}

function makeTrack(id, rawTitle, channel, duration) {
  return { id, source: 'youtube', ...cleanTrack(rawTitle, channel), duration: duration || 0, thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` };
}

// Accepts any of YouTube's video list item shapes
function videosFrom(data) {
  const out = [];
  for (const v of findAll(data, 'videoRenderer')) {
    const len = textOf(v.lengthText);
    if (v.videoId && len) out.push(makeTrack(v.videoId, textOf(v.title), textOf(v.ownerText || v.longBylineText), parseDuration(len)));
  }
  for (const v of findAll(data, 'playlistPanelVideoRenderer')) {
    if (v.videoId) out.push(makeTrack(v.videoId, textOf(v.title), textOf(v.longBylineText || v.shortBylineText), parseDuration(textOf(v.lengthText))));
  }
  for (const v of findAll(data, 'playlistVideoRenderer')) {
    if (v.videoId) out.push(makeTrack(v.videoId, textOf(v.title), textOf(v.shortBylineText), Number(v.lengthSeconds) || parseDuration(textOf(v.lengthText))));
  }
  for (const l of findAll(data, 'lockupViewModel')) {
    if (l.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' || !l.contentId) continue;
    const md = l.metadata?.lockupMetadataViewModel;
    const channel = md?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content || '';
    const badge = findAll(l.contentImage, 'thumbnailBadgeViewModel').map((b) => b.text).find((t) => /^\d+(:\d+)+$/.test(t || ''));
    out.push(makeTrack(l.contentId, md?.title?.content || '', channel, parseDuration(badge)));
  }
  return dedupe(out);
}

/* ---------------- YouTube ---------------- */
async function searchApi(q) {
  const s = await xfetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=25&q=${encodeURIComponent(q)}&key=${API_KEY}`).then((r) => r.json());
  if (s.error) throw new Error(s.error.message);
  const ids = s.items.map((i) => i.id.videoId).join(',');
  const d = await xfetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails,snippet&id=${ids}&key=${API_KEY}`).then((r) => r.json());
  return (d.items || []).map((v) => makeTrack(v.id, v.snippet.title, v.snippet.channelTitle, isoDuration(v.contentDetails.duration)));
}
// Song search: drop hour-long mixes/compilations and duplicate uploads of the same song
const COMPILATION = /\b(full\s+album|playlist|compilation|greatest\s+hits|best\s+of|top\s+\d+|non[\s-]?stop|hours?|mega\s*mix|mixtape|all\s+songs)\b/i;
function songsOnly(list) {
  const seen = new Set();
  return list.filter((t) => {
    if (t.duration > 15 * 60 || (t.duration > 9 * 60 && COMPILATION.test(t.title))) return false;
    const key = normalize(t.title.replace(/\s*\(.*?\)/g, '')) + '|' + normalize(t.artist);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
const search = (q) => cached('s:' + q.toLowerCase(), 60 * 60e3, async () =>
  songsOnly(API_KEY ? await searchApi(q) : videosFrom(await ytData('https://www.youtube.com/results?sp=EgIQAQ%253D%253D&search_query=' + encodeURIComponent(q)))));

// "Mix" radio: YouTube's auto-generated list of songs similar to a video
const radio = (id) => cached('r:' + id, 60 * 60e3, async () => {
  const d = await ytData(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}&list=RD${encodeURIComponent(id)}`);
  const panel = findAll(d, 'playlistPanelVideoRenderer').map((v) => ({ playlistPanelVideoRenderer: v }));
  return videosFrom(panel).filter((t) => t.id !== id && (!t.duration || (t.duration > 60 && t.duration < 15 * 60)));
});

// A public YouTube / YouTube Music playlist or album (first page, ~100 songs)
const playlist = (id) => cached('p:' + id, 30 * 60e3, async () => {
  const d = await ytData('https://www.youtube.com/playlist?list=' + encodeURIComponent(id));
  const title = textOf(findAll(d, 'pageHeaderViewModel')[0]?.title?.dynamicTextViewModel?.text) ||
    findAll(d, 'playlistMetadataRenderer')[0]?.title || 'YouTube playlist';
  return { id, title: title.replace(/^Album - /, ''), tracks: videosFrom(findAll(d, 'twoColumnBrowseResultsRenderer')) };
});

// Playlist / album search (for artist pages)
const albums = (q) => cached('a:' + q.toLowerCase(), 60 * 60e3, async () => {
  const d = await ytData('https://www.youtube.com/results?sp=EgIQAw%253D%253D&search_query=' + encodeURIComponent(q));
  const out = [];
  for (const l of findAll(d, 'lockupViewModel')) {
    if (!/PLAYLIST|ALBUM/.test(l.contentType || '') || !l.contentId) continue;
    const md = l.metadata?.lockupMetadataViewModel;
    const channel = md?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content || '';
    const count = findAll(l.contentImage, 'thumbnailBadgeViewModel').map((b) => b.text).find((t) => /\d/.test(t || '')) || '';
    const thumb = findAll(l.contentImage, 'thumbnailViewModel')[0]?.image?.sources?.[0]?.url || '';
    out.push({ id: l.contentId, title: (md?.title?.content || '').replace(/^Album - /, ''), channel: cleanChannel(channel), count, thumb });
  }
  for (const p of findAll(d, 'playlistRenderer')) {
    out.push({ id: p.playlistId, title: textOf(p.title).replace(/^Album - /, ''), channel: cleanChannel(textOf(p.shortBylineText)), count: (p.videoCount || '') + ' videos', thumb: p.thumbnails?.[0]?.thumbnails?.[0]?.url || '' });
  }
  return dedupe(out).map((a) => ({
    ...a,
    title: cleanTrack(a.title.replace(/\s*[(\[]?\b(full\s+album|official\s+album\s+playlist|album\s+playlist|deluxe\s+edition)\b[)\]]?/ig, ''), a.channel).title.replace(/[,\s-]+$/, ''),
  }));
});

/* ---------------- SoundCloud (public tracks & playlists via web client_id) ---------------- */
let scClient = { id: null, at: 0 };
async function getScClientId(force = false) {
  if (!force && scClient.id && Date.now() - scClient.at < 6 * 60 * 60e3) return scClient.id;
  const html = await xfetch('https://soundcloud.com', { headers: YT_HEADERS }).then((r) => r.text());
  const scripts = [...html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  for (const src of scripts.slice(-8).reverse()) {
    const js = await xfetch(src, { headers: YT_HEADERS }).then((r) => r.text());
    const m = js.match(/client_id\s*:\s*"([a-zA-Z0-9]{20,40})"/);
    if (m) { scClient = { id: m[1], at: Date.now() }; return m[1]; }
  }
  throw new Error('Could not get SoundCloud client ID');
}
async function scFetch(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const cid = await getScClientId(attempt > 0);
    const sep = url.includes('?') ? '&' : '?';
    const r = await xfetch(`${url}${sep}client_id=${encodeURIComponent(cid)}`, { headers: { 'User-Agent': YT_HEADERS['User-Agent'] } });
    if ((r.status === 401 || r.status === 403) && attempt === 0) { scClient.id = null; continue; }
    if (!r.ok) throw new Error('SoundCloud returned ' + r.status);
    return r.json();
  }
}
function scTranscoding(t) {
  if (!t || t.policy === 'SNIP' || t.policy === 'BLOCK' || t.streamable === false) return null;
  const list = (t.media?.transcodings || []).filter((tr) => !tr.snipped && tr.url && (tr.format?.protocol === 'progressive' || tr.format?.protocol === 'hls'));
  return list.find((tr) => tr.format?.protocol === 'progressive')
    || list.find((tr) => /aac_160k|mp3/i.test(tr.preset || '') || tr.format?.mime_type === 'audio/mpeg')
    || list[0]
    || null;
}
function scTrack(t) {
  const art = (t.artwork_url || t.user?.avatar_url || '').replace('-large.', '-t500x500.');
  return {
    id: 'sc:' + t.id,
    source: 'soundcloud',
    ...cleanTrack(t.title, t.user?.username || 'Unknown artist'),
    duration: Math.round((t.duration || 0) / 1000),
    thumb: art,
    permalink: t.permalink_url || '',
  };
}
const scSearch = (q) => cached('sc:' + q.toLowerCase(), 60 * 60e3, async () => {
  const j = await scFetch('https://api-v2.soundcloud.com/search/tracks?limit=25&q=' + encodeURIComponent(q));
  return dedupe((j.collection || []).filter(scTranscoding).map(scTrack));
});
const scStream = (id) => cached('scs:' + id, 5 * 60e3, async () => {
  const t = await scFetch('https://api-v2.soundcloud.com/tracks/' + encodeURIComponent(id));
  const tr = scTranscoding(t);
  if (!tr) throw new Error('This SoundCloud track is not streamable');
  const j = await scFetch(tr.url);
  if (!j?.url) throw new Error('Could not get SoundCloud stream URL');
  return { url: j.url, kind: tr.format?.protocol === 'progressive' ? 'progressive' : 'hls' };
});
const scPlaylist = (url) => cached('scp:' + url, 30 * 60e3, async () => {
  const data = await scFetch('https://api-v2.soundcloud.com/resolve?url=' + encodeURIComponent(url));
  if (data.kind === 'track') {
    const tracks = scTranscoding(data) ? [scTrack(data)] : [];
    return { id: 'sc:' + url, title: data.title || 'SoundCloud track', artist: data.user?.username || '', tracks };
  }
  const raw = (data.tracks || []).slice(0, 200);
  const missing = raw.filter((t) => !t.title && t.id).map((t) => t.id);
  const hydrated = new Map();
  for (let i = 0; i < missing.length; i += 50) {
    const batch = await scFetch('https://api-v2.soundcloud.com/tracks?ids=' + missing.slice(i, i + 50).join(','));
    for (const t of batch || []) hydrated.set(t.id, t);
  }
  const tracks = raw.map((t) => (t.title ? t : hydrated.get(t.id))).filter(scTranscoding).map(scTrack);
  return { id: 'sc:' + url, title: data.title || 'SoundCloud playlist', artist: data.user?.username || '', tracks };
});

/* ---------------- Radio Browser (free live internet radio stations) ---------------- */
const RB_HOSTS = ['https://de2.api.radio-browser.info', 'https://de1.api.radio-browser.info', 'https://fi1.api.radio-browser.info', 'https://nl1.api.radio-browser.info'];
async function rbFetch(path) {
  let err;
  for (const host of RB_HOSTS) {
    try {
      const r = await xfetch(host + path, { headers: UA });
      if (r.ok) return r.json();
      err = new Error('Radio Browser returned ' + r.status);
    } catch (e) { err = e; }
  }
  throw err || new Error('Radio Browser unavailable');
}
const radioSearch = (q) => cached('rb:' + q.toLowerCase(), 30 * 60e3, async () => {
  const qs = 'limit=16&hidebroken=true&order=clickcount&reverse=true';
  const [byName, byTag] = await Promise.all([
    rbFetch(`/json/stations/search?name=${encodeURIComponent(q)}&${qs}`).catch(() => []),
    rbFetch(`/json/stations/search?tag=${encodeURIComponent(q)}&${qs}`).catch(() => []),
  ]);
  const seen = new Set();
  const out = [];
  for (const s of [...byName, ...byTag]) {
    if (!s?.stationuuid || seen.has(s.stationuuid)) continue;
    seen.add(s.stationuuid);
    if (!s.url_resolved || !s.url_resolved.startsWith('https://')) continue;
    if (s.codec && !/^(MP3|AAC|AAC\+|OGG|OPUS|FLAC)$/i.test(s.codec)) continue;
    out.push({
      id: 'rb:' + s.stationuuid,
      source: 'radio',
      title: String(s.name || 'Radio station').trim(),
      artist: [s.countrycode || s.country, s.codec ? `${s.codec}${s.bitrate ? ' ' + s.bitrate + 'k' : ''}` : ''].filter(Boolean).join(' · ') || 'Live radio',
      duration: 0,
      live: true,
      thumb: (s.favicon || '').startsWith('https://') ? s.favicon : '',
      src: s.url_resolved,
      permalink: (s.homepage || '').startsWith('http') ? s.homepage : s.url_resolved,
    });
    if (out.length >= 20) break;
  }
  return out;
});

/* ---------------- Audius (open music platform, free full-length streams) ---------------- */
const AUDIUS = 'https://api.audius.co/v1';
const AUDIUS_APP = 'sourcetify';
function audiusTrack(t) {
  return {
    id: 'au:' + t.id,
    source: 'audius',
    ...cleanTrack(t.title, t.user?.name || 'Unknown artist'),
    duration: t.duration || 0,
    thumb: t.artwork?.['480x480'] || t.artwork?.['150x150'] || '',
    src: `${AUDIUS}/tracks/${t.id}/stream?app_name=${AUDIUS_APP}`,
  };
}
const audiusSearch = (q) => cached('au:' + q.toLowerCase(), 60 * 60e3, async () => {
  const r = await xfetch(`${AUDIUS}/tracks/search?query=${encodeURIComponent(q)}&app_name=${AUDIUS_APP}`);
  if (!r.ok) throw new Error('Audius returned ' + r.status);
  const j = await r.json();
  return (j.data || []).filter((t) => t.is_streamable !== false && !t.is_delete).map(audiusTrack);
});

/* ---------------- Internet Archive (free albums, live concerts, netlabels) ---------------- */
const IA_COLLECTIONS = 'collection:(etree OR audio_music OR netlabels OR 78rpm OR georgeblood OR opensource_audio OR livemusicarchive)';
const iaSearch = (q) => cached('ia:' + q.toLowerCase(), 60 * 60e3, async () => {
  const terms = q.replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim();
  const query = `(title:(${terms}) OR creator:(${terms})) AND mediatype:audio AND ${IA_COLLECTIONS}`;
  const url = 'https://archive.org/advancedsearch.php?' + new URLSearchParams({ q: query, rows: '24', output: 'json', 'sort[]': 'downloads desc' }) +
    '&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=date&fl[]=downloads';
  const r = await xfetch(url, { headers: UA });
  if (!r.ok) throw new Error('Internet Archive returned ' + r.status);
  const docs = (await r.json()).response?.docs || [];
  const one = (v) => (Array.isArray(v) ? v[0] : v) || '';
  return docs.map((d) => ({
    id: 'ia:' + d.identifier,
    title: one(d.title),
    channel: one(d.creator),
    count: d.date ? String(d.date).slice(0, 4) : '',
    thumb: `https://archive.org/services/img/${d.identifier}`,
  }));
});
const iaItem = (id) => cached('iai:' + id, 60 * 60e3, async () => {
  const r = await xfetch('https://archive.org/metadata/' + encodeURIComponent(id), { headers: UA });
  if (!r.ok) throw new Error('Internet Archive returned ' + r.status);
  const m = await r.json();
  if (!m.files) throw new Error('That Internet Archive item was not found');
  const one = (v) => (Array.isArray(v) ? v[0] : v) || '';
  const albumTitle = one(m.metadata?.title) || id;
  const albumArtist = one(m.metadata?.creator) || (albumTitle.match(/^(.+?)\s+[-–]\s+/) || [])[1] || 'Unknown artist';
  // "Some Folder/01_-_My_Song.mp3" -> "My Song"
  const titleFromName = (name) => name.split('/').pop().replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/^\s*\d{1,3}\s*[-.)]?\s*/, '').replace(/^-\s*/, '').trim();
  const files = m.files.filter((f) => /mp3/i.test(f.format || '') || /\.mp3$/i.test(f.name));
  // prefer the "VBR MP3" copy when an item has several bitrates of the same track
  const byTrack = new Map();
  for (const f of files) {
    const key = (f.original || f.name).replace(/\.[^.]+$/, '').replace(/_vbr$|_64kb$|_128kb$/i, '');
    const prev = byTrack.get(key);
    if (!prev || /VBR/i.test(f.format)) byTrack.set(key, f);
  }
  const num = (f) => parseInt(String(f.track || '').split('/')[0], 10);
  const tracks = [...byTrack.values()]
    .sort((a, b) => (num(a) || 1e9) - (num(b) || 1e9) || a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((f) => ({
      id: `ia:${id}/${f.name}`,
      source: 'archive',
      title: f.title || titleFromName(f.name) || f.name,
      artist: f.artist || f.creator || albumArtist,
      duration: Math.round(parseFloat(f.length) || (String(f.length || '').includes(':') ? parseDuration(f.length) : 0)),
      thumb: `https://archive.org/services/img/${id}`,
      src: `https://archive.org/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
    }));
  return { id: 'ia:' + id, title: albumTitle, artist: albumArtist, tracks };
});

/* ---------------- Spotify (public playlist/album track list, for import) ---------------- */
const spotify = (type, id) => cached(`sp:${type}:${id}`, 30 * 60e3, async () => {
  const r = await xfetch(`https://open.spotify.com/embed/${type}/${id}`, { headers: { 'User-Agent': YT_HEADERS['User-Agent'] } });
  if (!r.ok) throw new Error('Spotify returned ' + r.status + ' — is the playlist public?');
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
  if (!m) throw new Error('Could not read that Spotify page');
  const entity = findAll(JSON.parse(m[1]), 'entity')[0];
  if (!entity?.trackList) throw new Error('No songs found in that Spotify link');
  return {
    title: entity.name || entity.title || 'Spotify import',
    tracks: entity.trackList.map((t) => ({ title: t.title, artist: (t.subtitle || '').replace(/ /g, ' '), duration: Math.round((t.duration || 0) / 1000) })),
  };
});

/* ---------------- Lyrics (LRCLIB, free) ---------------- */
const lyrics = (artist, title, duration) => cached(`l:${artist}|${title}`, 6 * 60 * 60e3, async () => {
  const mainArtist = artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\band\b)\s*/i)[0] || artist;
  const track = title.replace(/\s*[(\[](feat|ft|with)[^)\]]*[)\]]/ig, '').trim();
  const pick = (j) => j && (j.syncedLyrics || j.plainLyrics) ? { synced: j.syncedLyrics || null, plain: j.plainLyrics || null, instrumental: !!j.instrumental } : null;
  const qs = new URLSearchParams({ artist_name: mainArtist, track_name: track });
  if (duration) qs.set('duration', String(duration));
  let r = await xfetch('https://lrclib.net/api/get?' + qs, { headers: UA });
  if (r.ok) { const p = pick(await r.json()); if (p) return p; }
  r = await xfetch('https://lrclib.net/api/search?' + new URLSearchParams({ q: `${mainArtist} ${track}` }), { headers: UA });
  if (!r.ok) return { none: true };
  const list = (await r.json()) || [];
  list.sort((a, b) => (!!b.syncedLyrics - !!a.syncedLyrics) || Math.abs((a.duration || 0) - duration) - Math.abs((b.duration || 0) - duration));
  // music videos often run longer than the song itself, so fall back to the best match even if lengths differ
  const best = list.find((x) => !duration || Math.abs((x.duration || 0) - duration) < 20) || list[0] || null;
  return pick(best) || { none: true };
});

/* ---------------- Static files: compressed once, kept in memory, revalidated with ETags ---------------- */
const staticCache = new Map(); // file -> { mtime, etag, raw, gz }
function serveStatic(req, res, file) {
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (st.isDirectory()) return false;
  let entry = staticCache.get(file);
  if (!entry || entry.mtime !== st.mtimeMs) {
    const raw = fs.readFileSync(file);
    const compressible = /\.(html|js|css|svg|json|webmanifest)$/.test(file);
    entry = { mtime: st.mtimeMs, etag: `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`, raw, gz: compressible ? zlib.gzipSync(raw, { level: 9 }) : null };
    staticCache.set(file, entry);
  }
  const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', ETag: entry.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); res.end(); return true; }
  if (entry.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' }); res.end(entry.gz);
  } else { res.writeHead(200, headers); res.end(entry.raw); }
  return true;
}

/* ---------------- HTTP ---------------- */
function readBody(req, limit = 4e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function lanAddresses() {
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !/virtualbox|vmware|vethernet|wsl|hyper-v|docker|loopback|tailscale|zerotier|vpn/i.test(name))
    .flatMap(([, list]) => list)
    .filter((i) => i && i.family === 'IPv4' && !i.internal && !/^169\.254\.|^192\.168\.56\./.test(i.address))
    .map((i) => `http://${i.address}:${activePort}`);
}
let publicUrl = null; // filled in by UPnP

const COOKIE_AGE = 365 * 24 * 3600;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const q = (k) => (url.searchParams.get(k) || '').trim();
  const ip = clientIp(req);
  try {
    // the Discord helper script itself (public: it holds no secrets)
    if (url.pathname === '/presence.js') {
      return serveStatic(req, res, path.join(__dirname, 'presence.js')) || send(res, 404, 'Not found', 'text/plain');
    }
    if (!url.pathname.startsWith('/api/')) {
      // the app's files are public; everything it does needs a key
      let file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
      return serveStatic(req, res, file) || serveStatic(req, res, path.join(PUBLIC, 'index.html'));
    }

    if (lockedOut(ip)) return send(res, 429, { error: 'Too many wrong keys. Try again in 15 minutes.' });

    if (url.pathname === '/api/login' && req.method === 'POST') {
      const { key } = JSON.parse(await readBody(req, 4096) || '{}');
      const user = userFromKey(String(key || '').trim());
      if (!user) { noteFailure(ip); return send(res, 401, { error: "That key doesn't work." }); }
      return send(res, 200, { user }, undefined, {
        'Set-Cookie': `st_key=${encodeURIComponent(String(key).trim())}; Path=/; Max-Age=${COOKIE_AGE}; HttpOnly; SameSite=Strict`,
      });
    }
    if (url.pathname === '/api/logout') {
      return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': 'st_key=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict' });
    }

    const desktopReq = isDesktopReq(req);
    const cfgUsers = loadConfig().users;
    const ownerUser = cfgUsers.owner ? 'owner' : (Object.keys(cfgUsers)[0] || 'owner');
    // keys are off unless "requireKey": true is set in data/config.json (turn it on before exposing the server)
    const user = (desktopReq || loadConfig().requireKey !== true) ? ownerUser : userFromKey(keyFromReq(req));
    if (!user) { if (keyFromReq(req)) noteFailure(ip); return send(res, 401, { error: 'Sign in with your key' }); }

    switch (url.pathname) {
      case '/api/me': {
        const seen = helperSeen.get(user) || 0;
        return send(res, 200, {
          user,
          desktop: desktopReq,
          discordHelper: Date.now() - seen < 30e3,
          discord: activeDiscordRpc ? activeDiscordRpc.getStatus() : null,
        });
      }
      case '/api/discord': {
        if (req.method === 'GET') return send(res, 200, activeDiscordRpc ? activeDiscordRpc.getStatus() : { configured: false, connected: false });
        if (req.method === 'POST') {
          const b = JSON.parse(await readBody(req, 4096) || '{}');
          const appId = String(b.appId || '').trim();
          if (appId && !/^\d{15,25}$/.test(appId)) return send(res, 400, { error: 'Enter a numeric Discord Application ID (15-25 digits).' });
          loadConfig().discordAppId = appId;
          saveConfig();
          if (activeDiscordRpc) activeDiscordRpc.setAppId(appId);
          return send(res, 200, { ok: true, discord: activeDiscordRpc ? activeDiscordRpc.getStatus() : null });
        }
        return send(res, 405, { error: 'Method not allowed' });
      }
      case '/api/search': {
        if (!q('q')) return send(res, 400, { error: 'Missing query' });
        const src = q('source') || 'youtube';
        if (src === 'soundcloud') return send(res, 200, { results: await scSearch(q('q')) });
        if (src === 'audius') return send(res, 200, { results: await audiusSearch(q('q')) });
        if (src === 'archive') return send(res, 200, { results: await iaSearch(q('q')) });
        if (src === 'radio') return send(res, 200, { results: await radioSearch(q('q')) });
        return send(res, 200, { results: await search(q('q')) });
      }
      case '/api/sc/stream': {
        if (!/^\d+$/.test(q('id'))) return send(res, 400, { error: 'Invalid SoundCloud track ID' });
        return send(res, 200, await scStream(q('id')));
      }
      case '/api/radio': return send(res, 200, { results: await radio(q('id')) });
      case '/api/playlist': {
        const pid = q('id');
        if (pid.startsWith('ia:')) return send(res, 200, await iaItem(pid.slice(3)));
        if (pid.startsWith('sc:')) return send(res, 200, await scPlaylist(pid.slice(3)));
        return send(res, 200, await playlist(pid));
      }
      case '/api/albums': return send(res, 200, { results: await albums(q('q')) });
      case '/api/spotify': return send(res, 200, await spotify(q('type') === 'album' ? 'album' : 'playlist', q('id').replace(/[^A-Za-z0-9]/g, '')));
      case '/api/lyrics': return send(res, 200, await lyrics(q('artist'), q('title'), Number(q('duration')) || 0));
      case '/api/img': {
        // Internet Archive covers don't allow pages to read their colours, so pass them through here (archive.org only)
        const u = new URL(q('u'));
        if (u.protocol !== 'https:' || !/(^|\.)archive\.org$/.test(u.hostname)) return send(res, 400, { error: 'Not allowed' });
        const r = await xfetch(u, { headers: UA });
        if (!r.ok) return send(res, r.status, { error: 'Image failed' });
        res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'private, max-age=604800' });
        return res.end(Buffer.from(await r.arrayBuffer()));
      }
      case '/api/info': return send(res, 200, { lan: HOST === '127.0.0.1' ? [] : lanAddresses(), public: publicUrl, port: activePort });
      case '/api/library':
        if (req.method === 'GET') return send(res, 200, readLibrary(user));
        if (req.method === 'PUT') { writeLibrary(user, { ...emptyLibrary(), ...JSON.parse(await readBody(req)) }); return send(res, 200, { ok: true }); }
        return send(res, 405, { error: 'Method not allowed' });
      case '/api/now': {
        // the app reports what's playing; the desktop RPC & Discord helper read it
        if (req.method === 'POST') {
          const b = JSON.parse(await readBody(req, 8192) || '{}');
          const entry = b && b.title ? {
            title: clip(b.title), artist: clip(b.artist), thumb: clip(b.thumb, 512), link: clip(b.link, 512), source: clip(b.source, 16),
            duration: Math.max(0, Number(b.duration) || 0), position: Math.max(0, Number(b.position) || 0),
            playing: !!b.playing, live: !!b.live, at: Date.now(), v: ++nowVersion,
          } : { playing: false, at: Date.now(), v: ++nowVersion };
          nowPlaying.set(user, entry);
          if (activeDiscordRpc && (desktopReq || user === ownerUser)) activeDiscordRpc.setNow(entry);
          return send(res, 204, '');
        }
        helperSeen.set(user, Date.now());
        const now = nowPlaying.get(user) || { playing: false, v: 0 };
        if (q('v') && Number(q('v')) === now.v) return send(res, 204, ''); // nothing changed
        return send(res, 200, now);
      }
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(url.pathname, e.message);
    return send(res, 500, { error: e.message });
  }
});
server.keepAliveTimeout = 5000;
server.headersTimeout = 10000;
server.requestTimeout = 30000;

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const onErr = (e) => { server.removeListener('listening', onOk); reject(e); };
    const onOk = () => { server.removeListener('error', onErr); resolve(server.address().port); };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(port, HOST);
  });
}

async function startServer({ desktopToken = '', discordRpc = null, fallbackPort = false } = {}) {
  activeDesktopToken = desktopToken;
  activeDiscordRpc = discordRpc;
  try {
    activePort = await listenOn(PORT);
  } catch (e) {
    if (e.code === 'EADDRINUSE' && fallbackPort && !process.env.PORT) {
      activePort = await listenOn(0);
    } else {
      throw e;
    }
  }
  console.log(`Sourcetify running at http://localhost:${activePort}`);
  const lan = HOST === '127.0.0.1' ? [] : lanAddresses();
  if (lan.length) console.log('On your network: ' + lan.join('  or  '));
  const upnpOn = process.env.UPNP ? process.env.UPNP !== '0' : config.upnp !== false;
  if (!upnpOn) console.log('UPnP: off');
  if (upnpOn && HOST !== '127.0.0.1') {
    (async () => {
      try {
        upnpMod = require('./upnp');
        const r = await upnpMod.open(activePort, 'Sourcetify');
        publicUrl = r.externalIp ? `http://${r.externalIp}:${activePort}` : null;
        console.log(`UPnP: opened port ${activePort} on your router.` + (publicUrl ? ` From anywhere: ${publicUrl}` : ''));
      } catch (e) {
        console.log(`UPnP: couldn't open the port automatically (${e.message}). Forward TCP port ${activePort} on your router by hand, or turn UPnP on there.`);
      }
    })();
  }
  return { port: activePort };
}

async function stopServer() {
  if (upnpMod) await upnpMod.close().catch(() => {});
  await new Promise((resolve) => (server.listening ? server.close(() => resolve()) : resolve()));
}

if (require.main === module) {
  const { createDiscordRpc } = require('./discord-rpc');
  const rpc = createDiscordRpc(loadConfig().discordAppId || '');
  const close = () => { rpc.stop(); stopServer().finally(() => process.exit(0)); };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  startServer({ discordRpc: rpc }).catch((e) => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use — is Sourcetify already running?`);
    else console.error(e);
    process.exit(1);
  });
}

module.exports = { startServer, stopServer, getConfig: loadConfig };
