/* Sourcetify — client */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = encodeURIComponent;
const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
const uid = () => Math.random().toString(36).slice(2, 10);
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
const FALLBACK_ART = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#1f1916"/><path d="M26 42V18l20-4v22" fill="none" stroke="#a3958c" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="21" cy="44" r="5" fill="#a3958c"/><circle cx="41" cy="39" r="5" fill="#a3958c"/></svg>');
const thumbSrc = (u) => u || FALLBACK_ART;
const clean = (t) => ({
  id: t.id, title: t.title, artist: t.artist, duration: t.duration, thumb: t.thumb,
  ...(t.source && t.source !== 'youtube' ? { source: t.source } : {}),
  ...(t.src ? { src: t.src } : {}),
  ...(t.permalink ? { permalink: t.permalink } : {}),
  ...(t.live ? { live: true } : {}),
});
const srcOf = (t) => (t && t.source && t.source !== 'youtube' ? t.source : 'youtube');
const SOURCE_NAME = { youtube: 'YouTube', soundcloud: 'SoundCloud', audius: 'Audius', archive: 'Internet Archive', radio: 'Radio' };
const shuffleArr = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const isPhone = () => matchMedia('(max-width: 760px)').matches;
async function api(path) {
  const r = await fetch(path);
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { showLogin(); throw new Error('Sign in first'); }
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}

/* ---------------- Sign in (every account has its own key and library) ---------------- */
let ME = null; // { user, discordHelper }
function showLogin(message) {
  const el = $('#login');
  if (!el.hidden && !message) return;
  el.hidden = false;
  $('#loginError').textContent = message || '';
  setTimeout(() => $('#loginKey').focus(), 50);
}
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = $('#loginKey').value.trim();
  if (!key) return;
  $('#loginGo').disabled = true;
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { showLogin(j.error || "That key doesn't work."); return; }
    location.reload();
  } catch { showLogin("Can't reach the server."); }
  finally { $('#loginGo').disabled = false; }
});
async function signOut() {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  P.pause();
  ['st.player', 'st.searches'].forEach((k) => localStorage.removeItem(k)); // next person on this device starts fresh
  location.hash = '#/';
  location.reload();
}

/* ---------------- Discord status: tell the server what's playing ---------------- */
const discordOn = () => localStorage.getItem('st.discord') !== 'off';
const trackLink = (t) => {
  const s = srcOf(t);
  if (s === 'archive') return `https://archive.org/details/${t.id.slice(3).split('/')[0]}`;
  if (s === 'audius') return `https://audius.co/search/${enc(t.artist + ' ' + t.title)}`;
  if (s === 'soundcloud') return t.permalink || `https://soundcloud.com/search?q=${enc(t.artist + ' ' + t.title)}`;
  if (s === 'radio') return t.permalink || t.src;
  return `https://www.youtube.com/watch?v=${alts[t.id] || t.id}`;
};
let nowTimer, lastNowSent = '';
function reportNow(immediate) {
  clearTimeout(nowTimer);
  nowTimer = setTimeout(() => {
    if (!ME) return;
    const t = current();
    const body = discordOn() && t ? {
      title: t.title, artist: t.artist, thumb: artUrl(t), link: trackLink(t), source: srcOf(t),
      duration: t.live ? 0 : Math.round(P.duration() || t.duration || 0), position: Math.round(P.time()),
      playing: S.playing, live: !!t.live,
    } : { playing: false };
    const sig = JSON.stringify({ ...body, position: Math.round(body.position / 5) }); // skip repeats
    if (sig === lastNowSent) return;
    lastNowSent = sig;
    fetch('/api/now', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  }, immediate ? 0 : 600);
}
// closing the tab: clear the status
addEventListener('pagehide', () => { if (ME && discordOn()) navigator.sendBeacon('/api/now', new Blob(['{"playing":false}'], { type: 'application/json' })); });

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15L20 12z"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.8 4.5c2.1 0 3.5 1.1 5.2 3 1.7-1.9 3.1-3 5.2-3 3.8 0 5.9 3.9 4.4 7.3C19.5 16.4 12 21 12 21"/></svg>',
  more: '<svg viewBox="0 0 24 24"><path d="M5 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4m7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4m7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24"><path d="M17 3l4 4-4 4V8h-2.6l-3 3.6-1.3-1.6L13.4 6H17zM3 6h4.6l9.8 12H17v-3l4 4-4 4v-3h-.6L6.6 8H3zm0 10h3.6l2.3-2.8 1.3 1.6L7.6 18H3z"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z"/></svg>',
  radio: '<svg viewBox="0 0 24 24"><path d="M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4M7.05 7.05l1.41 1.41a5 5 0 0 0 0 7.08l-1.41 1.41a7 7 0 0 1 0-9.9m9.9 0a7 7 0 0 1 0 9.9l-1.41-1.41a5 5 0 0 0 0-7.08zM4.22 4.22l1.42 1.42a9 9 0 0 0 0 12.72l-1.42 1.42a11 11 0 0 1 0-15.56m15.56 0a11 11 0 0 1 0 15.56l-1.42-1.42a9 9 0 0 0 0-12.72z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M11 3h2v10.2l3.6-3.6L18 11l-6 6-6-6 1.4-1.4 3.6 3.6zM4 19h16v2H4z"/></svg>',
};
const WAVE = '<span class="wave"><i></i><i></i><i></i></span>';

/* ---------------- Library (saved to data/library.json via server) ---------------- */
let lib = { liked: [], playlists: [], recent: [] };
let saveTimer;
function saveLib() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fetch('/api/library', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lib) })
      .catch(() => toast('Could not save library — is the server running?'));
  }, 300);
}
const isLiked = (id) => lib.liked.some((t) => t.id === id);
function toggleLike(track) {
  if (!track) return;
  if (isLiked(track.id)) {
    const before = lib.liked.slice();
    lib.liked = lib.liked.filter((t) => t.id !== track.id);
    toast('Removed from Liked songs', () => { lib.liked = before; saveLib(); refresh(); });
  }
  else { lib.liked.unshift(clean(track)); toast('Added to Liked songs'); }
  saveLib(); refresh();
}
const getPlaylist = (id) => lib.playlists.find((p) => p.id === id);
function addToPlaylist(pid, tracks) {
  const p = getPlaylist(pid);
  if (!p) return;
  const fresh = tracks.filter((t) => !p.tracks.some((x) => x.id === t.id));
  p.tracks.push(...fresh.map(clean));
  saveLib(); refresh();
  toast(fresh.length ? `Added to ${p.name}` : `Already in ${p.name}`);
}
function newPlaylist(name, tracks = []) {
  const p = { id: uid(), name, tracks: tracks.map(clean), created: Date.now() };
  lib.playlists.push(p);
  saveLib(); refresh();
  return p;
}
async function createPlaylist(withTracks = []) {
  const name = await ask('New playlist', `My playlist #${lib.playlists.length + 1}`);
  if (!name) return null;
  const p = newPlaylist(name, withTracks);
  toast(withTracks.length ? `Created ${name} and added song` : `Created ${name}`);
  return p;
}

/* ---------------- Player state ---------------- */
const S = {
  queue: [],        // tracks with a qid
  original: null,   // un-shuffled queue order while shuffle is on
  index: -1,
  shuffle: false,
  repeat: 'off',    // off | all | one
  autoplay: true,   // keep playing similar songs when the queue runs out
  volume: 80,
  muted: false,
  playing: false,
  tab: 'upnext',
};
const alts = JSON.parse(localStorage.getItem('st.alts') || '{}'); // track id -> embeddable replacement id
const current = () => S.queue[S.index] || null;
const withQid = (t) => ({ ...clean(t), qid: uid() });

function persistPlayer(pos) {
  localStorage.setItem('st.player', JSON.stringify({
    queue: S.queue, original: S.original, index: S.index, shuffle: S.shuffle, repeat: S.repeat, autoplay: S.autoplay,
    volume: S.volume, muted: S.muted, tab: S.tab, pos: pos ?? P.time(),
  }));
}
function restorePlayer() {
  try {
    const p = JSON.parse(localStorage.getItem('st.player'));
    if (p) Object.assign(S, {
      queue: p.queue || [], original: p.original, index: p.index ?? -1, shuffle: !!p.shuffle, repeat: p.repeat || 'off',
      autoplay: p.autoplay ?? true, volume: p.volume ?? 80, muted: !!p.muted, tab: p.tab || 'upnext',
    });
    return p?.pos || 0;
  } catch { return 0; }
}

function playList(list, start = 0, { shuffle = null } = {}) {
  if (!list.length) return;
  if (shuffle !== null) S.shuffle = shuffle;
  const q = list.map(withQid);
  if (S.shuffle) {
    S.original = q.slice();
    const first = start ?? Math.floor(Math.random() * q.length);
    S.queue = [q[first], ...shuffleArr(q.filter((_, i) => i !== first))];
    S.index = 0;
  } else {
    S.original = null;
    S.queue = q;
    S.index = start ?? 0;
  }
  loadCurrent(true);
}
function jumpTo(i) { S.index = i; loadCurrent(true); }
function playNext(track) {
  const t = withQid(track);
  if (S.index < 0) { S.queue = [t]; S.index = 0; loadCurrent(true); return; }
  S.queue.splice(S.index + 1, 0, t);
  if (S.original) { const ci = S.original.findIndex((x) => x.qid === current().qid); S.original.splice(ci + 1, 0, t); }
  toast('Playing next'); refresh(); persistPlayer();
}
function addToQueue(tracks) {
  const ts = tracks.map(withQid);
  S.queue.push(...ts);
  if (S.original) S.original.push(...ts);
  if (S.index < 0) { S.index = 0; loadCurrent(true); }
  toast(ts.length > 1 ? `Added ${ts.length} songs to queue` : 'Added to queue');
  refresh(); persistPlayer();
}
function removeFromQueue(i) {
  if (i === S.index) return;
  const [t] = S.queue.splice(i, 1);
  if (S.original) S.original = S.original.filter((x) => x.qid !== t.qid);
  if (i < S.index) S.index--;
  refresh(); persistPlayer();
}
async function next(auto = false) {
  if (!S.queue.length) return;
  if (S.index < S.queue.length - 1) S.index++;
  else if (S.repeat === 'all') S.index = 0;
  else if (S.autoplay && await extendWithRadio()) S.index++;
  else { if (auto) setPlaying(false); return; }
  loadCurrent(true);
}
function prev() {
  if (P.time() > 3) { P.seek(0); return; }
  if (S.index > 0) { S.index--; loadCurrent(true); }
  else P.seek(0);
}
function toggleShuffle() {
  S.shuffle = !S.shuffle;
  const cur = current();
  if (cur) {
    if (S.shuffle) {
      S.original = S.queue.slice();
      S.queue = [cur, ...shuffleArr(S.queue.filter((t) => t.qid !== cur.qid))];
      S.index = 0;
    } else if (S.original) {
      S.queue = S.original;
      S.original = null;
      S.index = Math.max(0, S.queue.findIndex((t) => t.qid === cur.qid));
    }
  }
  toast(S.shuffle ? 'Shuffle on' : 'Shuffle off');
  refresh(); persistPlayer();
}
function cycleRepeat() {
  S.repeat = { off: 'all', all: 'one', one: 'off' }[S.repeat];
  toast({ off: 'Repeat off', all: 'Repeat all', one: 'Repeat one' }[S.repeat]);
  refresh(); persistPlayer();
}
function togglePlay() {
  if (!current()) { if (lib.recent.length) playList(lib.recent, 0); return; }
  if (S.playing) P.pause(); else P.play();
}

/* ---------------- Radio / autoplay ---------------- */
let radioLoading = null;
// Radio comes from YouTube's "Mix" lists; for Audius/Archive songs, find the same song on YouTube first
async function ytSeedId(track) {
  if (srcOf(track) === 'youtube') return track.id;
  if (track.live) return null;
  const m = await matchSong(track);
  return m?.id || null;
}
async function radioFor(track) {
  const id = await ytSeedId(track);
  if (!id) return [];
  return (await api('/api/radio?id=' + enc(id))).results || [];
}
function extendWithRadio() {
  const seed = current();
  if (!seed || seed.live) return Promise.resolve(false);
  if (radioLoading) return radioLoading;
  radioLoading = (async () => {
    try {
      const r = { results: await radioFor(seed) };
      const seen = new Set([...S.queue.slice(-80).map((t) => t.id), ...lib.recent.slice(0, 20).map((t) => t.id)]);
      const titles = new Set(S.queue.slice(-80).map((t) => norm(t.title)));
      const add = (r.results || []).filter((t) => !seen.has(t.id) && !titles.has(norm(t.title))).slice(0, 15).map((t) => ({ ...withQid(t), auto: true }));
      if (!add.length) return false;
      S.queue.push(...add);
      if (S.original) S.original.push(...add);
      refresh(); persistPlayer();
      return true;
    } catch { return false; }
    finally { setTimeout(() => { radioLoading = null; }); }
  })();
  return radioLoading;
}
async function startRadio(track) {
  toast(`Starting radio from “${track.title}”…`);
  try {
    const results = await radioFor(track);
    if (!results.length) throw new Error('none');
    playList([track, ...results], 0, { shuffle: false });
    S.autoplay = true;
  } catch { toast('Could not start radio'); }
}

/* ---------------- Playback engines ----------------
   YouTube songs play through a hidden YouTube player (video kept invisible so YouTube streams normally).
   SoundCloud, Audius, Internet Archive, and Radio play directly through an <audio> element
   (with hls.js for SoundCloud HLS streams), which also keeps playing in the background on phones. */
let yt, ytReady = false, resumePos = 0, failCount = 0, ytPending = null;
const audio = new Audio();
audio.preload = 'auto';
let engine = null; // 'yt' | 'audio'
let hls = null;
let loadSeq = 0;
function destroyHls() { if (hls) { hls.destroy(); hls = null; } }
function clearAudio() { destroyHls(); audio.pause(); audio.removeAttribute('src'); audio.load(); }

/* Background play for YouTube songs on phones.
   Phones pause a hidden page's YouTube player when the screen turns off. Two things fight that:
   1. keepAlive: a looping silent track, so the page counts as "playing audio" (stays awake and
      gets lock-screen controls) while a YouTube song plays.
   2. auto-resume: if the YouTube player pauses while the page is hidden and you didn't ask
      it to, start it again. */
const keepAlive = (() => {
  const n = 8000, buf = new Uint8Array(44 + n), dv = new DataView(buf.buffer);
  const w = (o, s) => [...s].forEach((c, i) => { buf[o + i] = c.charCodeAt(0); });
  w(0, 'RIFF'); dv.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
  w(36, 'data'); dv.setUint32(40, n, true); buf.fill(128, 44); // 1 second of 8-bit silence
  const a = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
  a.loop = true;
  return a;
})();
let keepAliveWanted = false;
function keepAliveOn() { keepAliveWanted = true; keepAlive.play().catch(() => {}); }
function keepAliveOff() { keepAliveWanted = false; keepAlive.pause(); }
// the phone paused it (incoming call, headphones unplugged): pause the song too, don't fight it
keepAlive.addEventListener('pause', () => { if (keepAliveWanted && engine === 'yt' && S.wantPlay) P.pause(); });
let resumeTries = 0;
function resumeYtSoon() {
  if (resumeTries >= 8) return;
  resumeTries++;
  setTimeout(() => {
    if (engine === 'yt' && S.wantPlay && ytReady && yt.getPlayerState() !== YT.PlayerState.PLAYING) yt.playVideo();
  }, 250 * resumeTries);
}
document.addEventListener('visibilitychange', () => {
  // back on screen: make sure the song is still going
  if (!document.hidden && engine === 'yt' && S.wantPlay && ytReady && yt.getPlayerState() !== YT.PlayerState.PLAYING) {
    resumeTries = 0; yt.playVideo();
  }
});

const P = {
  async load(t, autoplay, at = 0) {
    const seq = ++loadSeq;
    S.wantPlay = !!autoplay;
    resumeTries = 0;
    const src = srcOf(t);
    if (src === 'youtube') {
      if (autoplay) keepAliveOn(); // start inside the tap, so phones allow it
      if (engine === 'audio') clearAudio();
      engine = 'yt';
      const videoId = alts[t.id] || t.id;
      if (!ytReady) { ytPending = { videoId, autoplay, at }; return; }
      if (autoplay) yt.loadVideoById({ videoId, startSeconds: at });
      else yt.cueVideoById({ videoId, startSeconds: at });
    } else if (src === 'soundcloud') {
      if (engine === 'yt' && ytReady) yt.stopVideo();
      keepAliveOff();
      destroyHls();
      engine = 'audio';
      if (autoplay) { audio.src = keepAlive.src; audio.play().catch(() => {}); }
      else { audio.pause(); audio.removeAttribute('src'); }
      try {
        const s = await api('/api/sc/stream?id=' + enc(t.id.slice(3)));
        if (seq !== loadSeq || current()?.id !== t.id) return;
        if (s.kind === 'hls' && window.Hls && Hls.isSupported()) {
          hls = new Hls({ startPosition: at > 0 ? at : -1 });
          hls.loadSource(s.url);
          hls.attachMedia(audio);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (seq !== loadSeq) return;
            if (autoplay && S.wantPlay) audio.play().catch(() => setPlaying(false));
          });
          hls.on(Hls.Events.ERROR, (_, data) => {
            if (data.fatal && seq === loadSeq) {
              destroyHls();
              const cur = current();
              toast(`Couldn't play “${cur?.title}” — skipping`);
              if (++failCount < 5) next(true); else { failCount = 0; setPlaying(false); }
            }
          });
        } else {
          audio.src = s.url;
          if (at) audio.addEventListener('loadedmetadata', () => { if (seq === loadSeq) audio.currentTime = at; }, { once: true });
          if (autoplay && S.wantPlay) audio.play().catch(() => setPlaying(false));
        }
      } catch {
        if (seq !== loadSeq || current()?.id !== t.id) return;
        toast(`Couldn't play “${t.title}” — skipping`);
        if (++failCount < 5) next(true); else { failCount = 0; setPlaying(false); }
      }
    } else {
      if (engine === 'yt' && ytReady) yt.stopVideo();
      keepAliveOff(); // the real <audio> element handles background play itself
      destroyHls();
      engine = 'audio';
      audio.src = t.src;
      if (at && !t.live) audio.addEventListener('loadedmetadata', () => { if (seq === loadSeq) audio.currentTime = at; }, { once: true });
      if (autoplay) audio.play().catch(() => setPlaying(false));
    }
  },
  play() {
    S.wantPlay = true; resumeTries = 0;
    if (engine === 'audio') audio.play().catch(() => {});
    else { keepAliveOn(); if (ytReady) yt.playVideo(); }
  },
  pause() {
    S.wantPlay = false;
    if (engine === 'audio') audio.pause();
    else { keepAliveOff(); if (ytReady) yt.pauseVideo(); }
  },
  seek(s) { if (current()?.live) return; if (engine === 'audio') audio.currentTime = s; else if (ytReady) yt.seekTo(s, true); reportNow(); },
  time() { return engine === 'audio' ? audio.currentTime || 0 : ytReady ? yt.getCurrentTime() || 0 : 0; },
  duration() { return engine === 'audio' ? (isFinite(audio.duration) ? audio.duration : 0) : ytReady ? yt.getDuration() || 0 : 0; },
  volume(v, muted) {
    audio.volume = v / 100; audio.muted = muted;
    if (ytReady) { yt.setVolume(v); muted ? yt.mute() : yt.unMute(); }
  },
};
function onEnded() {
  if (S.repeat === 'one') { P.seek(0); P.play(); }
  else next(true);
}
audio.addEventListener('playing', () => { if (engine === 'audio' && audio.src !== keepAlive.src) { setPlaying(true); failCount = 0; } });
audio.addEventListener('pause', () => { if (engine === 'audio' && audio.src !== keepAlive.src && !audio.ended) setPlaying(false); });
audio.addEventListener('ended', () => { if (engine === 'audio' && audio.src !== keepAlive.src) onEnded(); });
audio.addEventListener('error', () => {
  if (engine !== 'audio' || !audio.getAttribute('src') || audio.src === keepAlive.src) return;
  const t = current();
  toast(`Couldn't play “${t?.title}” — skipping`);
  if (++failCount < 5) next(true); else { failCount = 0; setPlaying(false); }
});

window.onYouTubeIframeAPIReady = () => {
  yt = new YT.Player('yt', {
    width: '200', height: '200',
    playerVars: { autoplay: 0, controls: 0, rel: 0, playsinline: 1, iv_load_policy: 3, disablekb: 1, fs: 0, origin: location.origin },
    events: {
      onReady() {
        ytReady = true;
        P.volume(S.volume, S.muted);
        if (ytPending) {
          const { videoId, autoplay, at } = ytPending;
          ytPending = null;
          if (autoplay) yt.loadVideoById({ videoId, startSeconds: at }); else yt.cueVideoById({ videoId, startSeconds: at });
        }
      },
      onStateChange(e) {
        if (engine !== 'yt') return;
        const st = YT.PlayerState;
        if (e.data === st.PLAYING) { setPlaying(true); failCount = 0; resumeTries = 0; S.wantPlay = true; keepAliveOn(); }
        else if (e.data === st.PAUSED) {
          // paused by the phone (screen off / app switched), not by you: start it again
          if (S.wantPlay && document.hidden) resumeYtSoon();
          else { S.wantPlay = false; setPlaying(false); keepAliveOff(); }
        }
        else if (e.data === st.ENDED) onEnded();
        else if ((e.data === st.CUED || e.data === st.UNSTARTED) && S.wantPlay && document.hidden) resumeYtSoon();
      },
      onError(e) { if (engine === 'yt') handleError(e.data); },
    },
  });
};

let lastRecentId = null;
function loadCurrent(autoplay, startAt = 0) {
  const t = current();
  refresh();
  if (!t) return;
  P.load(t, autoplay, startAt);
  if (autoplay && lastRecentId !== t.id) {
    lastRecentId = t.id;
    lib.recent = [clean(t), ...lib.recent.filter((x) => x.id !== t.id)].slice(0, 40);
    saveLib();
  }
  // queue nearly finished? line up similar songs so "Up next" never runs dry
  if (S.autoplay && S.repeat === 'off' && S.index >= S.queue.length - 2) extendWithRadio();
  if (S.tab === 'lyrics' || document.body.classList.contains('np-open')) loadLyrics();
  updateMediaSession(t);
  persistPlayer(startAt);
}

// Some uploads (often label "official" videos) block embedding. Find an embeddable copy of the same song.
async function handleError(code) {
  const t = current();
  if (!t) return;
  const tried = new Set([t.id, alts[t.id]]);
  if ([100, 101, 150, 2, 5].includes(code)) {
    try {
      const r = await api('/api/search?q=' + enc(`${t.artist} ${t.title} audio`));
      const near = (r.results || []).filter((v) => !tried.has(v.id) && !(t.triedAlts || []).includes(v.id) && (!t.duration || Math.abs(v.duration - t.duration) < 25));
      const alt = near[0];
      if (alt && (t.triedAlts || []).length < 3) {
        t.triedAlts = [...(t.triedAlts || []), alt.id];
        alts[t.id] = alt.id;
        localStorage.setItem('st.alts', JSON.stringify(alts));
        yt.loadVideoById(alt.id);
        return;
      }
    } catch { /* fall through */ }
  }
  delete alts[t.id];
  localStorage.setItem('st.alts', JSON.stringify(alts));
  toast(`Couldn't play “${t.title}” — skipping`);
  if (++failCount < 5) next(true); else { failCount = 0; setPlaying(false); }
}

function setPlaying(p) {
  S.playing = p;
  document.body.classList.toggle('is-playing', p);
  const t = current();
  document.title = t ? `${p ? '▶ ' : ''}${t.title} · ${t.artist}` : 'Sourcetify';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = p ? 'playing' : 'paused';
  document.querySelectorAll('.track.playing').forEach((r) => r.classList.toggle('is-playing', p));
  reportNow();
}

function updateMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title, artist: t.artist,
    artwork: [{ src: artUrl(t), sizes: '480x480', type: 'image/jpeg' }],
  });
}
if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => P.play());
  navigator.mediaSession.setActionHandler('pause', () => P.pause());
  try { navigator.mediaSession.setActionHandler('seekto', (d) => P.seek(d.seekTime)); } catch { /* unsupported */ }
  navigator.mediaSession.setActionHandler('nexttrack', () => next());
  navigator.mediaSession.setActionHandler('previoustrack', () => prev());
}

/* progress loop */
let seeking = false, tick = 0;
setInterval(() => {
  const curTrack = current();
  if (!curTrack) return;
  const cur = P.time();
  if (curTrack.live) {
    $('#tDur').textContent = 'LIVE';
    $('#seek').disabled = true;
    $('#tCur').textContent = fmt(cur);
    setRange($('#seek'), 1000);
    return;
  }
  $('#seek').disabled = false;
  const dur = P.duration() || curTrack.duration || 0;
  $('#tDur').textContent = fmt(dur);
  if (!seeking) {
    $('#tCur').textContent = fmt(cur);
    setRange($('#seek'), dur ? (cur / dur) * 1000 : 0);
  }
  syncLyrics(cur);
  if (S.playing && ++tick % 20 === 0) persistPlayer(cur);
}, 250);

function setRange(el, v) {
  el.value = v;
  el.style.setProperty('--p', `${(v / el.max) * 100}%`);
}

/* ---------------- Lyrics ---------------- */
let lyr = { id: null, data: null, lines: [], active: -1, loading: false };
let lyrUserScroll = 0;
function parseLrc(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (m) out.push({ t: +m[1] * 60 + +m[2], text: m[3] });
  }
  return out;
}
async function loadLyrics() {
  const t = current();
  if (!t) { lyr = { id: null }; return renderLyrics(); }
  if (t.live) { lyr = { id: t.id, data: { live: true }, lines: [], active: -1, loading: false }; return renderLyrics(); }
  if (lyr.id === t.id) return renderLyrics();
  lyr = { id: t.id, data: null, lines: [], active: -1, loading: true };
  renderLyrics();
  try {
    const d = await api(`/api/lyrics?artist=${enc(t.artist)}&title=${enc(t.title)}&duration=${t.duration || 0}`);
    if (lyr.id !== t.id) return;
    lyr = { id: t.id, data: d, lines: d.synced ? parseLrc(d.synced) : [], active: -1, loading: false };
  } catch {
    if (lyr.id === t.id) lyr = { id: t.id, data: { none: true }, lines: [], active: -1, loading: false };
  }
  renderLyrics();
}
function renderLyrics() {
  const el = $('#lyrics');
  const t = current();
  if (!t) { el.innerHTML = `<div class="lyr-empty">Play a song to see its lyrics</div>`; return; }
  if (lyr.loading) { el.innerHTML = `<div class="spinner"></div>`; return; }
  const d = lyr.data || {};
  if (d.live) el.innerHTML = `<div class="lyr-empty">Live radio stream</div>`;
  else if (d.instrumental) el.innerHTML = `<div class="lyr-empty">♪ Instrumental ♪</div>`;
  else if (lyr.lines.length) el.innerHTML = lyr.lines.map((l, i) => `<p data-li="${i}" data-t="${l.t}">${esc(l.text) || '♪'}</p>`).join('') + '<div class="lyr-src">Lyrics from LRCLIB · click a line to jump</div>';
  else if (d.plain) el.innerHTML = d.plain.split('\n').map((l) => `<p class="plain">${esc(l) || '&nbsp;'}</p>`).join('') + '<div class="lyr-src">Lyrics from LRCLIB (not synced)</div>';
  else el.innerHTML = `<div class="lyr-empty">No lyrics found for this song</div>`;
  lyr.active = -1;
}
function syncLyrics(cur) {
  if (!lyr.lines?.length || $('#lyrics').hidden) return;
  let i = -1;
  for (let k = 0; k < lyr.lines.length; k++) { if (lyr.lines[k].t <= cur + 0.25) i = k; else break; }
  if (i === lyr.active) return;
  const el = $('#lyrics');
  el.querySelector('p.active')?.classList.remove('active');
  lyr.active = i;
  const p = el.querySelector(`p[data-li="${i}"]`);
  if (p) {
    p.classList.add('active');
    if (Date.now() - lyrUserScroll > 4000) el.scrollTo({ top: p.offsetTop - el.clientHeight / 2 + p.clientHeight / 2, behavior: 'smooth' });
  }
}
$('#lyrics').addEventListener('wheel', () => { lyrUserScroll = Date.now(); }, { passive: true });
$('#lyrics').addEventListener('touchmove', () => { lyrUserScroll = Date.now(); }, { passive: true });
$('#lyrics').addEventListener('click', (e) => {
  const p = e.target.closest('p[data-t]');
  if (p) { P.seek(+p.dataset.t); lyrUserScroll = 0; }
});
function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.np-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#upNext').hidden = tab !== 'upnext';
  $('#lyrics').hidden = tab !== 'lyrics';
  $('#lyricsBtn').classList.toggle('on', tab === 'lyrics');
  if (tab === 'lyrics') loadLyrics();
  persistPlayer();
}

/* ---------------- Rendering ---------------- */
const lists = {}; // key -> tracks currently rendered, for delegated events
let route = { name: 'home' };
let searchState = { q: '', results: null, loading: false, error: null };
let artistState = { name: null };
let albumState = { id: null };
let phoneUrls = [], publicUrl = null;

// Big square cover: YouTube's hqdefault has letterbox bars, which the .yt-art class crops away
function artUrl(t) { return srcOf(t) === 'youtube' ? `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg` : thumbSrc(t.thumb); }
function artHTML(tracks, cls = '') {
  const thumbs = [...new Set(tracks.map((t) => t.thumb).filter(Boolean))].slice(0, 4);
  if (thumbs.length >= 4) return `<div class="mosaic ${cls}">${thumbs.map((u) => `<img src="${esc(u)}" alt="">`).join('')}</div>`;
  if (thumbs.length) return `<img class="${cls}" src="${esc(thumbs[0])}" alt="" style="object-fit:cover">`;
  return `<div class="art-ph ${cls}">${ICON.note}</div>`;
}
/* Colours from cover art: tint the now-playing panel and page headers */
const colorCache = new Map();
function coverColor(url) {
  if (!url) return Promise.resolve(null);
  if (colorCache.has(url)) return Promise.resolve(colorCache.get(url));
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 24;
        const x = c.getContext('2d');
        x.drawImage(img, 0, 0, 24, 24);
        const d = x.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, wsum = 0;
        for (let i = 0; i < d.length; i += 4) {
          const max = Math.max(d[i], d[i + 1], d[i + 2]), min = Math.min(d[i], d[i + 1], d[i + 2]);
          const w = 0.05 + (max - min) / 255 * (max > 30 && min < 235 ? 1 : 0.1); // favour colourful pixels
          r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; wsum += w;
        }
        // to HSL, then keep it dark and rich enough to sit behind white text
        r /= wsum * 255; g /= wsum * 255; b /= wsum * 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
        let h = 0, s = 0;
        if (max !== min) {
          const dd = max - min;
          s = l > 0.5 ? dd / (2 - max - min) : dd / (max + min);
          h = max === r ? (g - b) / dd + (g < b ? 6 : 0) : max === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
          h *= 60;
        }
        const color = `hsl(${Math.round(h)} ${Math.round(Math.min(0.7, Math.max(0.28, s)) * 100)}% ${Math.round(Math.min(0.4, Math.max(0.24, l)) * 100)}%)`;
        colorCache.set(url, color);
        resolve(color);
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = /(^|\.)archive\.org\//.test(url.replace(/^https?:\/\//, '')) ? '/api/img?u=' + enc(url) : url;
  });
}
let pageColorFor = null;
function setPageColor(url) {
  pageColorFor = url;
  if (!url) { document.documentElement.style.removeProperty('--page-color'); return; }
  coverColor(url).then((c) => { if (pageColorFor === url && c) document.documentElement.style.setProperty('--page-color', c); });
}

const badge = (t) => (srcOf(t) === 'youtube' ? '' : `<span class="src-badge ${srcOf(t)}">${SOURCE_NAME[srcOf(t)]}</span>`);

function trackRows(key, tracks, ctx = {}) {
  lists[key] = tracks;
  const cur = current();
  if (!tracks.length) return '';
  return `<div class="tracks" data-list="${key}" data-ctx='${esc(JSON.stringify(ctx))}'>${tracks.map((t, i) => {
    const playing = cur && t.id === cur.id;
    return `<div class="track${playing ? ' playing' + (S.playing ? ' is-playing' : '') : ''}" data-i="${i}" draggable="true">
      <div class="t-num"><span>${i + 1}</span>${WAVE}<span class="t-playicon">${ICON.play}</span></div>
      <div class="t-main" data-act="play">
        <img class="t-thumb" loading="lazy" src="${esc(thumbSrc(t.thumb))}" alt="">
        <div class="t-text"><div class="t-title" title="${esc(t.title)}">${esc(t.title)}</div><div class="t-sub">${badge(t)}<button class="t-artist link" data-artist="${esc(t.artist)}">${esc(t.artist)}</button></div></div>
      </div>
      <div class="t-dur">${t.live ? '<span class="live-pill">LIVE</span>' : t.duration ? fmt(t.duration) : ''}</div>
      <div class="t-btns">
        <button class="icon-btn like${isLiked(t.id) ? ' on' : ''}" data-act="like" title="Like">${ICON.heart}</button>
        <button class="icon-btn" data-act="more" title="More">${ICON.more}</button>
      </div>
    </div>`;
  }).join('')}</div>`;
}

function heroHTML({ kicker, title, sub, art }) {
  return `<div class="hero">${art}<div class="hero-text"><div class="hero-kicker">${kicker}</div><h1>${esc(title)}</h1><div class="hero-sub">${sub}</div></div></div>`;
}
const totalTime = (ts) => {
  const s = ts.reduce((a, t) => a + (t.duration || 0), 0);
  return s >= 3600 ? `${Math.floor(s / 3600)} hr ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`;
};
const countLabel = (n) => `${n} song${n === 1 ? '' : 's'}`;
// shimmering placeholder rows while results load
const spinner = `<div class="skeleton">${Array.from({ length: 6 }, (_, i) => `<div class="sk-row" style="--d:${i * 60}ms"><i class="sk-thumb"></i><span><i class="sk-line" style="width:${50 + ((i * 37) % 35)}%"></i><i class="sk-line short"></i></span></div>`).join('')}</div>`;

const SUGGESTIONS = ['lofi hip hop', 'Taylor Swift', 'Drake', 'The Weeknd', '90s hits', 'Kendrick Lamar', 'Fleetwood Mac', 'jazz classics', 'Billie Eilish', 'house music mix', 'Arctic Monkeys', 'Bad Bunny'];
const chipsHTML = () => `<div class="chips">${SUGGESTIONS.map((s) => `<button class="chip" data-search="${esc(s)}">${esc(s)}</button>`).join('')}</div>`;

function libraryCards() {
  return [
    `<button class="card" data-go="#/liked"><div class="art-ph liked c-art">${ICON.heart}</div><div class="c-title">Liked songs</div><div class="c-sub">${countLabel(lib.liked.length)}</div>${lib.liked.length ? `<span class="c-play" data-playpl="liked">${ICON.play}</span>` : ''}</button>`,
    ...lib.playlists.map((p) => `<button class="card" data-go="#/playlist/${p.id}">${artHTML(p.tracks, 'c-art')}<div class="c-title">${esc(p.name)}</div><div class="c-sub">${countLabel(p.tracks.length)}</div>${p.tracks.length ? `<span class="c-play" data-playpl="${p.id}">${ICON.play}</span>` : ''}</button>`),
    `<button class="card card-action" data-action="new-playlist"><div class="art-ph c-art">${ICON.plus}</div><div class="c-title">New playlist</div><div class="c-sub">Start from scratch</div></button>`,
    `<button class="card card-action" data-action="import"><div class="art-ph c-art">${ICON.download}</div><div class="c-title">Import playlist</div><div class="c-sub">Spotify, YouTube, or SoundCloud</div></button>`,
  ].join('');
}

function renderView() {
  renderViewInner();
  const r = route.name;
  if (r === 'liked') { pageColorFor = 'liked'; document.documentElement.style.setProperty('--page-color', 'hsl(12 70% 38%)'); }
  else setPageColor(
    r === 'playlist' ? getPlaylist(route.id)?.tracks[0]?.thumb
      : r === 'album' ? albumState.tracks?.[0]?.thumb
      : r === 'artist' ? artistState.songs?.[0]?.thumb
      : null);
}

function tilesHTML(key, tracks) {
  lists[key] = tracks;
  const cur = current();
  return `<div class="tracks tiles" data-list="${key}" data-ctx='{"name":"${key}"}'>${tracks.map((t, i) => `
    <div class="track tile${cur && cur.id === t.id ? ' playing' + (S.playing ? ' is-playing' : '') : ''}" data-i="${i}" draggable="true">
      <div class="t-main" data-act="play">
        <img class="t-thumb" loading="lazy" src="${esc(thumbSrc(t.thumb))}" alt="">
        <div class="t-text"><div class="t-title">${esc(t.title)}</div><div class="t-artist">${esc(t.artist)}</div></div>
        ${WAVE}<span class="tile-play">${ICON.play}</span>
      </div>
    </div>`).join('')}</div>`;
}

function renderViewInner() {
  const v = $('#view');
  document.body.dataset.route = route.name;

  if (route.name === 'home') {
    const h = new Date().getHours();
    const greeting = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    const seed = lib.recent[0];
    v.innerHTML = `
      <h1 class="h2 greeting">${greeting}</h1>
      ${seed ? `<div class="actions"><button class="btn" data-radio-recent>${ICON.radio} Radio based on “${esc(seed.title)}”</button></div>` : ''}
      ${lib.recent.length ? `<h2 class="h2">Recently played</h2>${tilesHTML('recent', lib.recent.slice(0, 9))}` :
        `<div class="empty"><b>Play anything.</b>Search for any song or artist to start listening.</div>`}
      <h2 class="h2">Your library</h2><div class="grid">${libraryCards()}</div>
      <h2 class="h2">Try searching</h2>${chipsHTML()}`;
  }

  else if (route.name === 'search') {
    const { q, tab, results, loading, errors } = searchState;
    if (!q) {
      const recent = recentSearches();
      v.innerHTML = (recent.length ? `<div class="row-between"><h2 class="h2">Recent searches</h2><button class="btn ghost" data-clear-searches>Clear</button></div>
        <div class="chips">${recent.map((s) => `<button class="chip recent-chip" data-search="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : '') +
        `<h2 class="h2">Browse</h2>${chipsHTML()}`;
      return;
    }
    const yt = results.youtube || [], sc = results.soundcloud || [], au = results.audius || [], ia = results.archive || [], rb = results.radio || [];
    const count = { youtube: yt.length, soundcloud: sc.length, audius: au.length, archive: ia.length, radio: rb.length };
    const tabs = `<div class="src-tabs">${['all', ...SOURCES].map((s) => `<button class="src-tab${tab === s ? ' active' : ''}" data-src-tab="${s}">${s === 'all' ? 'All' : SOURCE_NAME[s]}${s !== 'all' && !loading[s] ? ` <small>${count[s]}</small>` : ''}</button>`).join('')}</div>`;
    const albumGrid = (list) => `<div class="grid">${list.map((al) => `
      <button class="card" data-go="#/album/${enc(al.id)}"><img class="c-art" src="${esc(thumbSrc(al.thumb))}" alt="" loading="lazy" style="object-fit:cover"><div class="c-title">${esc(al.title)}</div><div class="c-sub">${esc(al.channel)}${al.count ? ' · ' + esc(al.count) : ''}</div></button>`).join('')}</div>`;
    const section = (s, body) => loading[s] ? spinner : errors[s] ? `<div class="empty small">${SOURCE_NAME[s]} search failed: ${esc(errors[s])}</div>` : body;
    const none = (s) => `<div class="empty small">No ${SOURCE_NAME[s]} results for “${esc(q)}”</div>`;
    let body = '';
    if (tab === 'all') {
      const nq = norm(q);
      const artists = [...new Map(yt.slice(0, 8).filter((t) => norm(t.artist).length > 1 && nq.includes(norm(t.artist))).map((t) => [norm(t.artist), t])).values()].slice(0, 3);
      body = (artists.length ? `<div class="artist-chips">${artists.map((t) => `<button class="artist-chip" data-artist="${esc(t.artist)}"><img src="${esc(t.thumb)}" alt=""><span><small>Artist</small>${esc(t.artist)}</span></button>`).join('')}</div>` : '') +
        `<div class="row-between"><h2 class="h2">Songs · YouTube</h2>${yt.length > 8 ? '<button class="btn ghost" data-src-tab="youtube">See all</button>' : ''}</div>` +
        section('youtube', yt.length ? trackRows('search', yt.slice(0, 8), { name: 'search' }) : none('youtube')) +
        `<div class="row-between"><h2 class="h2">Songs · SoundCloud</h2>${sc.length > 6 ? '<button class="btn ghost" data-src-tab="soundcloud">See all</button>' : ''}</div>` +
        section('soundcloud', sc.length ? trackRows('search-sc', sc.slice(0, 6), { name: 'search' }) : none('soundcloud')) +
        `<div class="row-between"><h2 class="h2">Songs · Audius</h2>${au.length > 5 ? '<button class="btn ghost" data-src-tab="audius">See all</button>' : ''}</div>` +
        section('audius', au.length ? trackRows('search-au', au.slice(0, 5), { name: 'search' }) : none('audius')) +
        `<div class="row-between"><h2 class="h2">Live stations · Radio</h2>${rb.length > 5 ? '<button class="btn ghost" data-src-tab="radio">See all</button>' : ''}</div>` +
        section('radio', rb.length ? trackRows('search-rb', rb.slice(0, 5), { name: 'search' }) : none('radio')) +
        `<div class="row-between"><h2 class="h2">Albums & live recordings · Internet Archive</h2>${ia.length > 6 ? '<button class="btn ghost" data-src-tab="archive">See all</button>' : ''}</div>` +
        section('archive', ia.length ? albumGrid(ia.slice(0, 6)) : none('archive'));
    } else if (tab === 'archive') {
      body = section('archive', ia.length ? `<p class="hint">Free albums, live concerts and netlabel releases. Open one to play it.</p>${albumGrid(ia)}` : none('archive'));
    } else if (tab === 'radio') {
      body = section('radio', rb.length ? `<p class="hint">Live internet radio stations worldwide.</p>${trackRows('search-rb', rb, { name: 'search' })}` : none('radio'));
    } else {
      const map = { youtube: [yt, 'search'], soundcloud: [sc, 'search-sc'], audius: [au, 'search-au'] };
      const [list, key] = map[tab] || [[], 'search'];
      body = section(tab, list.length ? `<div class="actions"><button class="btn ghost" data-act-list="queue-all" data-list-key="${key}">Add all to queue</button></div>${trackRows(key, list, { name: 'search' })}` : none(tab));
    }
    v.innerHTML = tabs + body;
  }

  else if (route.name === 'artist') {
    const a = artistState;
    if (a.loading) { v.innerHTML = spinner; return; }
    if (a.error) { v.innerHTML = `<div class="empty"><b>Couldn't load ${esc(a.name)}</b>${esc(a.error)}</div>`; return; }
    v.innerHTML = heroHTML({
      kicker: 'Artist', title: a.name, sub: `${countLabel(a.songs.length)} · ${a.albums.length} albums & playlists`,
      art: a.songs[0] ? `<img class="hero-art round" src="https://i.ytimg.com/vi/${a.songs[0].id}/hqdefault.jpg" alt="">` : `<div class="art-ph hero-art round">${ICON.note}</div>`,
    }) + `<div class="actions">
        <button class="big-play" data-act-list="play" data-list-key="artist" title="Play">${ICON.play}</button>
        <button class="icon-btn" data-act-list="shuffle" data-list-key="artist" title="Shuffle play">${ICON.shuffle}</button>
        <button class="btn ghost" data-artist-radio>${ICON.radio} Artist radio</button>
      </div>
      <h2 class="h2">Popular</h2>${trackRows('artist', a.showAll ? a.songs : a.songs.slice(0, 10), { name: 'artist' })}
      ${a.songs.length > 10 && !a.showAll ? '<button class="btn ghost show-more" data-show-all>Show more</button>' : ''}
      ${a.albums.length ? `<h2 class="h2">Albums & playlists</h2><div class="grid">${a.albums.map((al) => `
        <button class="card" data-go="#/album/${enc(al.id)}"><img class="c-art" src="${esc(al.thumb)}" alt="" style="object-fit:cover"><div class="c-title">${esc(al.title)}</div><div class="c-sub">${esc(al.channel)}${al.count ? ' · ' + esc(al.count) : ''}</div></button>`).join('')}</div>` : ''}`;
  }

  else if (route.name === 'album') {
    const a = albumState;
    if (a.loading) { v.innerHTML = spinner; return; }
    if (a.error) { v.innerHTML = `<div class="empty"><b>Couldn't load this playlist</b>${esc(a.error)}</div>`; return; }
    v.innerHTML = heroHTML({ kicker: a.id.startsWith('ia:') ? `Internet Archive${a.artist ? ' · ' + esc(a.artist) : ''}` : a.id.startsWith('sc:') ? `SoundCloud${a.artist ? ' · ' + esc(a.artist) : ''}` : 'YouTube playlist', title: a.title, sub: `${countLabel(a.tracks.length)}${a.tracks.length ? ' · ' + totalTime(a.tracks) : ''}`, art: artHTML(a.tracks, 'hero-art') }) +
      `<div class="actions">
        ${a.tracks.length ? `<button class="big-play" data-act-list="play" data-list-key="album">${ICON.play}</button><button class="icon-btn" data-act-list="shuffle" data-list-key="album" title="Shuffle play">${ICON.shuffle}</button>` : ''}
        <button class="btn ghost" data-save-album>Save to my playlists</button>
      </div>` + trackRows('album', a.tracks, { name: 'album' });
  }

  else if (route.name === 'liked') {
    v.innerHTML = heroHTML({ kicker: 'Playlist', title: 'Liked songs', sub: `${countLabel(lib.liked.length)} · ${totalTime(lib.liked)}`, art: `<div class="art-ph liked hero-art">${ICON.heart}</div>` }) +
      (lib.liked.length ? `<div class="actions"><button class="big-play" data-act-list="play" data-list-key="liked">${ICON.play}</button><button class="icon-btn" data-act-list="shuffle" data-list-key="liked" title="Shuffle play">${ICON.shuffle}</button></div>${trackRows('liked', lib.liked, { name: 'liked' })}`
        : `<div class="empty"><b>Songs you like will appear here</b>Tap the heart on any song.</div>`);
  }

  else if (route.name === 'playlist') {
    const p = getPlaylist(route.id);
    if (!p) { location.hash = '#/'; return; }
    v.innerHTML = heroHTML({ kicker: 'Playlist', title: p.name, sub: `${countLabel(p.tracks.length)}${p.tracks.length ? ' · ' + totalTime(p.tracks) : ''}`, art: artHTML(p.tracks, 'hero-art') }) +
      `<div class="actions">
        ${p.tracks.length ? `<button class="big-play" data-act-list="play" data-list-key="pl">${ICON.play}</button><button class="icon-btn" data-act-list="shuffle" data-list-key="pl" title="Shuffle play">${ICON.shuffle}</button>` : ''}
        <button class="btn ghost" data-pl-act="rename">Rename</button>
        <button class="btn ghost" data-pl-act="delete">Delete</button>
      </div>` +
      (p.tracks.length ? trackRows('pl', p.tracks, { name: 'playlist', pid: p.id })
        : `<div class="empty"><b>This playlist is empty</b>Search for songs, then use ⋯ → Add to playlist, or drag songs onto it in the sidebar.</div>`);
  }

  else if (route.name === 'queue') {
    const cur = current();
    const upcoming = S.queue.slice(S.index + 1);
    v.innerHTML = `<h1 class="h2 greeting">Queue</h1>
      <label class="switch-row"><input type="checkbox" id="autoplayToggle" ${S.autoplay ? 'checked' : ''}><span class="switch"></span>
        <span><b>Autoplay</b><br><small>When your queue ends, keep playing similar songs</small></span></label>
      <div class="phone-tip"><b>Screen off on your phone?</b> Sourcetify keeps YouTube songs going in the background.
        If your browser still stops them, open Sourcetify in <b>Firefox for Android</b> with the free
        <b>Video Background Play Fix</b> add-on. SoundCloud, Audius, Internet Archive, and Radio always keep playing.</div>` +
      (cur ? `<h2 class="h2">Now playing</h2>${trackRows('queue-now', [cur], { name: 'queue-now' })}` : `<div class="empty"><b>Your queue is empty</b>Play a song or add songs with ⋯ → Add to queue.</div>`) +
      (upcoming.length ? `<div class="row-between"><h2 class="h2">Next up</h2><button class="btn ghost" data-clear-queue>Clear</button></div>${trackRows('queue-next', upcoming, { name: 'upnext' })}` : '');
  }

  else if (route.name === 'settings') {
    const isDesktop = !!ME?.desktop;
    const d = ME?.discord || {};
    const linked = isDesktop ? !!d.connected : !!ME?.discordHelper;
    const statusText = isDesktop
      ? (d.connected ? `Connected to Discord${d.username ? ' as ' + d.username : ''}.`
        : !d.configured ? 'Enter a Discord Application ID below once to enable Rich Presence.'
        : d.error ? `${d.error}.` : 'Waiting for Discord…')
      : (linked ? 'Discord helper is connected.' : 'Discord helper not running.');
    const helperCmd = `node presence.js --server ${location.origin} --key YOUR_KEY --app YOUR_DISCORD_APP_ID`;
    v.innerHTML = `<h1 class="h2 greeting">Settings</h1>
      <section class="set-card">
        <h2>Account</h2>
        ${isDesktop
          ? `<p>Signed in automatically as <b>${esc(ME?.user || 'owner')}</b> in Sourcetify Desktop. Likes, playlists and history sync with any phone using your key.</p>`
          : `<p>Signed in as <b>${esc(ME?.user || '')}</b>. Your likes, playlists and history belong to this key.</p>
             <button class="btn ghost" data-sign-out>Sign out on this device</button>`}
      </section>
      <section class="set-card">
        <h2>Discord status</h2>
        <label class="switch-row"><input type="checkbox" id="discordToggle" ${discordOn() ? 'checked' : ''}><span class="switch"></span>
          <span><b>Show what I'm listening to</b><br><small>Turn off to keep a song private. Applies to this device.</small></span></label>
        <p class="set-status ${linked ? 'ok' : ''}">${esc(statusText)}</p>
        ${isDesktop ? `
          <form id="discordAppForm" class="set-form">
            <input id="discordAppInput" type="text" inputmode="numeric" placeholder="Discord Application ID" value="${esc(d.appId || '')}" autocomplete="off" />
            <button class="btn" type="submit">Save</button>
          </form>
          <small>Discord requires a registered Application ID from the <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">Discord Developer Portal</a> (name it <b>Sourcetify</b>). Once saved here, Rich Presence connects automatically whenever Discord is open.</small>
        ` : `
          <details ${linked ? '' : 'open'}>
            <summary>Set up the Discord helper</summary>
            <ol class="set-steps">
              <li>On the computer where Discord is open, install <a href="https://nodejs.org" target="_blank" rel="noopener">Node.js</a>.</li>
              <li>Go to the <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">Discord Developer Portal</a>, press <b>New Application</b>, name it <b>Sourcetify</b> (that name shows on your profile), and copy its <b>Application ID</b>.</li>
              <li>Download <a href="/presence.js" download>presence.js</a>, then in that folder run:
                <code class="cmd">${esc(helperCmd)}</code>
                with your key and the Application ID filled in. After the first time, just <code>node presence.js</code>.</li>
            </ol>
            <small>It shows your song on any device you play on, as long as the helper is running somewhere with Discord open.</small>
          </details>
        `}
      </section>`;
  }
}

function renderSidebar() {
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === route.name));
  $('#playlistNav').innerHTML = lib.playlists.map((p) => `
    <button class="pl-link${route.name === 'playlist' && route.id === p.id ? ' active' : ''}" data-go="#/playlist/${p.id}" data-pid="${p.id}">
      ${artHTML(p.tracks, 'pl-art')}<span style="min-width:0"><div class="pl-name">${esc(p.name)}</div><div class="pl-count">${countLabel(p.tracks.length)}</div></span>
    </button>`).join('') || `<div class="side-empty">No playlists yet</div>`;
  $('#phoneInfo').innerHTML = (publicUrl ? `<b>Listen from anywhere</b><code>${esc(publicUrl)}</code><br>` : '') +
    (phoneUrls.length ? `<b>Same Wi-Fi</b>${phoneUrls.map((u) => `<code>${esc(u)}</code>`).join('<br>')}` : '');
}

function renderNowPlaying() {
  const t = current();
  $('#npTitle').textContent = t ? t.title : '—';
  $('#npArtist').textContent = t ? t.artist : '';
  $('#npArtist').dataset.artist = t ? t.artist : '';
  $('#pTitle').textContent = t ? t.title : '';
  $('#pArtist').textContent = t ? t.artist : '';
  if (t) $('#pThumb').src = thumbSrc(t.thumb); else $('#pThumb').removeAttribute('src');
  const art = $('#npArt');
  if (t) {
    if (art.dataset.for !== t.id) {
      art.src = artUrl(t); art.dataset.for = t.id;
      coverColor(t.thumb).then((c) => { if (current()?.id === t.id && c) document.documentElement.style.setProperty('--np-color', c); });
    }
    art.hidden = false;
  }
  else { art.hidden = true; art.dataset.for = ''; }
  art.classList.toggle('yt-art', !!t && srcOf(t) === 'youtube');
  $('#npSource').textContent = t ? `Streaming from ${SOURCE_NAME[srcOf(t)]}` : '';
  $('#pLike').classList.toggle('on', !!t && isLiked(t.id));
  $('#shuffleBtn').classList.toggle('on', S.shuffle);
  $('#repeatBtn').classList.toggle('on', S.repeat !== 'off');
  $('#repeatBtn').classList.toggle('one', S.repeat === 'one');
  const upcoming = S.queue.slice(S.index + 1, S.index + 41);
  lists['upnext'] = upcoming;
  const firstAuto = upcoming.findIndex((u) => u.auto);
  $('#upNext').innerHTML = upcoming.length ? `<div class="tracks" data-list="upnext" data-ctx='{"name":"upnext"}'>${upcoming.map((u, i) => `
    ${i === firstAuto ? '<div class="auto-label">Autoplay · similar songs</div>' : ''}
    <div class="track" data-i="${i}">
      <div class="t-main" data-act="play"><img class="t-thumb" loading="lazy" src="${esc(thumbSrc(u.thumb))}" alt=""><div class="t-text"><div class="t-title">${esc(u.title)}</div><div class="t-artist">${esc(u.artist)}</div></div></div>
      <div class="t-btns"><button class="icon-btn" data-act="unqueue" title="Remove">${ICON.x}</button></div>
    </div>`).join('')}</div>` : `<div class="side-empty">${radioLoading ? 'Finding similar songs…' : 'Nothing queued'}</div>`;
}

function refresh() { renderSidebar(); renderView(); renderNowPlaying(); }

/* ---------------- Routing ---------------- */
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const name = parts[0] || 'home';
  const arg = decodeURIComponent(parts.slice(1).join('/'));
  route = { name: ['home', 'search', 'liked', 'playlist', 'queue', 'artist', 'album', 'settings'].includes(name) ? name : 'home', id: arg };
  if (route.name === 'search') {
    if (document.activeElement !== $('#searchInput')) $('#searchInput').value = arg;
    if (arg !== searchState.q) runSearch(arg);
  }
  if (route.name === 'artist' && artistState.name !== arg) loadArtist(arg);
  if (route.name === 'album' && albumState.id !== arg) loadAlbum(arg);
  if (route.name === 'settings') api('/api/me').then((m) => { ME = m; if (route.name === 'settings') renderView(); }).catch(() => {});
  closeSheet();
  refresh();
  const v = $('#view');
  v.scrollTop = 0;
  v.classList.remove('enter'); void v.offsetWidth; v.classList.add('enter'); // soft fade-in for the new page
  clearTimeout(parseRoute.t);
  parseRoute.t = setTimeout(() => v.classList.remove('enter'), 400);
}
window.addEventListener('hashchange', parseRoute);

const recentSearches = () => JSON.parse(localStorage.getItem('st.searches') || '[]');
function rememberSearch(q) {
  q = (q || '').trim();
  if (q.length < 2) return;
  localStorage.setItem('st.searches', JSON.stringify([q, ...recentSearches().filter((s) => s.toLowerCase() !== q.toLowerCase())].slice(0, 10)));
}
const SOURCES = ['youtube', 'soundcloud', 'audius', 'archive', 'radio'];
async function runSearch(q) {
  const tab = searchState.tab || 'all';
  searchState = { q, tab, results: {}, loading: Object.fromEntries(SOURCES.map((s) => [s, !!q])), errors: {} };
  refresh();
  if (!q) return;
  await Promise.all(SOURCES.map(async (s) => {
    try {
      const r = await api(`/api/search?source=${s}&q=${enc(q)}`);
      if (searchState.q !== q) return;
      searchState.results[s] = r.results || [];
    } catch (e) {
      if (searchState.q !== q) return;
      searchState.errors[s] = e.message || 'Search failed';
      searchState.results[s] = [];
    }
    searchState.loading[s] = false;
    if (route.name === 'search') renderView();
  }));
}

async function loadArtist(name) {
  artistState = { name, loading: true };
  try {
    const [s, a] = await Promise.all([api('/api/search?q=' + enc(name)), api('/api/albums?q=' + enc(name + ' album')).catch(() => ({ results: [] }))]);
    if (artistState.name !== name) return;
    const n = norm(name);
    const byArtist = (s.results || []).filter((t) => norm(t.artist).includes(n) || (norm(t.artist).length > 2 && n.includes(norm(t.artist))));
    const pool = byArtist.length >= 5 ? byArtist : s.results || [];
    const seenTitles = new Set();
    const songs = pool.filter((t) => { const k = norm(t.title.replace(/\(.*?\)|\[.*?\]/g, '')); return !seenTitles.has(k) && seenTitles.add(k); });
    const albums = (a.results || []).sort((x, y) => (norm(y.channel).includes(n) ? 1 : 0) - (norm(x.channel).includes(n) ? 1 : 0)).slice(0, 12);
    artistState = { name, songs, albums, loading: false };
  } catch (e) {
    artistState = { name, loading: false, error: e.message };
  }
  if (route.name === 'artist') renderView();
}

async function loadAlbum(id) {
  albumState = { id, loading: true };
  try {
    const p = await api('/api/playlist?id=' + enc(id));
    if (albumState.id !== id) return;
    albumState = { id, title: p.title, artist: p.artist, tracks: p.tracks || [], loading: false };
  } catch (e) {
    albumState = { id, loading: false, error: e.message };
  }
  if (route.name === 'album') renderView();
}

/* ---------------- Import (Spotify / YouTube / SoundCloud) ---------------- */
function parseImportUrl(s) {
  s = s.trim();
  const sp = s.match(/spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(playlist|album)\/([A-Za-z0-9]+)/) || s.match(/spotify:(playlist|album):([A-Za-z0-9]+)/);
  if (sp) return { kind: 'spotify', type: sp[1], id: sp[2] };
  const yt = s.match(/[?&]list=([A-Za-z0-9_-]+)/);
  if (yt) return { kind: 'youtube', id: yt[1] };
  if (/^(PL|OLAK5uy_|RD|UU|FL)[A-Za-z0-9_-]{10,}$/.test(s)) return { kind: 'youtube', id: s };
  const sc = s.match(/^https?:\/\/(?:m\.)?soundcloud\.com\/[^?\s#]+\/sets\/[^?\s#]+/i);
  if (sc) return { kind: 'soundcloud', url: sc[0] };
  return null;
}
const VARIANT = /\b(live|cover|karaoke|instrumental|8d|slowed|sped|reverb|nightcore|remix|reaction|tutorial|lesson|piano)\b/i;
async function matchSong(t) {
  const mainArtist = t.artist.split(/,|&| feat\.? /i)[0].trim();
  const coreTitle = t.title.replace(/\s*[(\[-].*$/, '').trim() || t.title;
  const r = await api('/api/search?q=' + enc(`${mainArtist} ${coreTitle}`));
  let best = null, bestScore = -Infinity;
  for (const c of (r.results || []).slice(0, 10)) {
    let s = 0;
    if (t.duration && c.duration) s -= Math.min(Math.abs(c.duration - t.duration), 90) * 0.6;
    if (norm(c.title).includes(norm(coreTitle))) s += 25;
    if (norm(c.artist).includes(norm(mainArtist)) || norm(mainArtist).includes(norm(c.artist))) s += 15;
    for (const w of (c.title.match(VARIANT) || [])) if (!new RegExp(w, 'i').test(t.title)) s -= 30;
    if (s > bestScore) { best = c; bestScore = s; }
  }
  return bestScore > -20 ? best : null;
}
let importRun = 0;
function openImport() {
  $('#importModal').hidden = false;
  $('#importStatus').textContent = '';
  $('#importProgress').hidden = true;
  $('#importGo').disabled = false;
  $('#importInput').value = '';
  setTimeout(() => $('#importInput').focus());
}
$('#importCancel').onclick = () => { importRun++; $('#importModal').hidden = true; };
$('#importForm').onsubmit = async (e) => {
  e.preventDefault();
  const target = parseImportUrl($('#importInput').value);
  const status = $('#importStatus'), bar = $('#importProgress');
  if (!target) { status.textContent = "That doesn't look like a Spotify, YouTube, or SoundCloud playlist link."; return; }
  const run = ++importRun;
  $('#importGo').disabled = true;
  status.textContent = 'Reading playlist…';
  try {
    if (target.kind === 'youtube' || target.kind === 'soundcloud') {
      const p = await api('/api/playlist?id=' + enc(target.kind === 'soundcloud' ? 'sc:' + target.url : target.id));
      if (run !== importRun) return;
      if (!p.tracks.length) throw new Error('No songs found — is the playlist public?');
      const pl = newPlaylist(p.title, p.tracks);
      $('#importModal').hidden = true;
      toast(`Imported ${countLabel(p.tracks.length)}`);
      location.hash = '#/playlist/' + pl.id;
      return;
    }
    const sp = await api(`/api/spotify?type=${target.type}&id=${target.id}`);
    if (run !== importRun) return;
    const found = new Array(sp.tracks.length).fill(null);
    let done = 0;
    bar.hidden = false;
    const update = () => {
      status.textContent = `Finding “${sp.title}” songs on YouTube… ${done} / ${sp.tracks.length}`;
      bar.firstElementChild.style.width = `${(done / sp.tracks.length) * 100}%`;
    };
    update();
    let next = 0;
    const worker = async () => {
      while (next < sp.tracks.length && run === importRun) {
        const i = next++;
        for (let attempt = 0; attempt < 3 && !found[i]; attempt++) {
          try { found[i] = await matchSong(sp.tracks[i]); break; }
          catch { await new Promise((r) => setTimeout(r, 800 * (attempt + 1))); } // network hiccup: retry
        }
        done++; update();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (run !== importRun) return;
    const tracks = found.filter(Boolean);
    const missed = sp.tracks.filter((_, i) => !found[i]);
    const pl = newPlaylist(sp.title, tracks);
    $('#importModal').hidden = true;
    toast(missed.length ? `Imported ${tracks.length} of ${sp.tracks.length} songs (${missed.length} not found)` : `Imported all ${countLabel(tracks.length)}`);
    if (missed.length) console.info('Not found:', missed.map((t) => `${t.artist} – ${t.title}`).join('\n'));
    location.hash = '#/playlist/' + pl.id;
  } catch (err) {
    if (run === importRun) { status.textContent = err.message || 'Import failed'; bar.hidden = true; $('#importGo').disabled = false; }
  }
};

/* ---------------- Menus & dialogs ---------------- */
const menu = $('#menu');
function openMenu(x, y, html, handlers) {
  menu.innerHTML = html;
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  menu.onclick = (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    closeMenu();
    handlers[b.dataset.m]?.(b.dataset.arg);
  };
}
function closeMenu() { menu.hidden = true; }
document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
document.addEventListener('touchstart', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, { passive: true });

function trackMenu(e, track, ctx, i) {
  const html = `
    <button data-m="next">Play next</button>
    <button data-m="queue">Add to queue</button>
    ${!track.live ? `<button data-m="radio">${ICON.radio} Start radio</button>` : ''}
    ${ctx.name === 'upnext' ? '<button data-m="unqueue">Remove from queue</button>' : ''}
    <hr><div class="menu-label">Add to playlist</div>
    <button data-m="newpl">+ New playlist</button>
    ${lib.playlists.map((p) => `<button data-m="addpl" data-arg="${p.id}">${esc(p.name)}</button>`).join('')}
    <hr>
    <button data-m="like">${isLiked(track.id) ? 'Remove from Liked songs' : 'Save to Liked songs'}</button>
    ${!track.live ? '<button data-m="artist">Go to artist</button>' : ''}
    ${ctx.name === 'playlist' ? '<button data-m="rmpl">Remove from this playlist</button>' : ''}
    <button data-m="yt">Open on ${SOURCE_NAME[srcOf(track)]}</button>`;
  openMenu(e.clientX, e.clientY, html, {
    next: () => playNext(track),
    queue: () => addToQueue([track]),
    radio: () => startRadio(track),
    unqueue: () => removeFromQueue(S.index + 1 + i),
    newpl: () => createPlaylist([track]),
    addpl: (pid) => addToPlaylist(pid, [track]),
    like: () => toggleLike(track),
    artist: () => { location.hash = '#/artist/' + enc(track.artist); },
    rmpl: () => {
      const p = getPlaylist(ctx.pid);
      const [gone] = p.tracks.splice(i, 1);
      saveLib(); refresh();
      toast(`Removed from ${p.name}`, () => { p.tracks.splice(i, 0, gone); saveLib(); refresh(); });
    },
    yt: () => window.open(trackLink(track), '_blank'),
  });
}

function ask(title, value = '') {
  return new Promise((resolve) => {
    const modal = $('#modal'), input = $('#modalInput');
    $('#modalTitle').textContent = title;
    input.value = value;
    modal.hidden = false;
    setTimeout(() => { input.focus(); input.select(); });
    const done = (v) => { modal.hidden = true; $('#modalForm').onsubmit = null; $('#modalCancel').onclick = null; resolve(v); };
    $('#modalForm').onsubmit = (e) => { e.preventDefault(); done(input.value.trim() || null); };
    $('#modalCancel').onclick = () => done(null);
    modal.onmousedown = (e) => { if (e.target === modal) done(null); };
  });
}

let toastTimer;
// toast(message) or toast(message, undoFn) — the second shows an Undo button for a few seconds
function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button class="toast-undo">Undo</button>' : ''}`;
  if (undo) t.querySelector('.toast-undo').onclick = () => { undo(); t.classList.remove('show'); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), undo ? 5000 : 2600);
}

/* Phone: now-playing sheet */
function openSheet() { if (isPhone() && current()) { document.body.classList.add('np-open'); if (S.tab === 'lyrics') loadLyrics(); } }
function closeSheet() { document.body.classList.remove('np-open'); }

/* ---------------- Events ---------------- */
function listFromKey(key) {
  if (key === 'liked') return lib.liked;
  if (key === 'pl') return getPlaylist(route.id)?.tracks || [];
  return lists[key] || [];
}

document.addEventListener('click', async (e) => {
  const artistLink = e.target.closest('[data-artist]');
  if (artistLink && artistLink.dataset.artist) { e.stopPropagation(); location.hash = '#/artist/' + enc(artistLink.dataset.artist); return; }

  const playpl = e.target.closest('[data-playpl]');
  if (playpl) {
    const ts = playpl.dataset.playpl === 'liked' ? lib.liked : getPlaylist(playpl.dataset.playpl)?.tracks || [];
    return playList(ts, 0, { shuffle: false });
  }
  const action = e.target.closest('[data-action]');
  if (action) {
    if (action.dataset.action === 'import') openImport();
    if (action.dataset.action === 'new-playlist') { const p = await createPlaylist(); if (p) location.hash = '#/playlist/' + p.id; }
    return;
  }
  const go = e.target.closest('[data-go]');
  if (go) { location.hash = go.dataset.go; return; }

  const srcTab = e.target.closest('[data-src-tab]');
  if (srcTab) { searchState.tab = srcTab.dataset.srcTab; renderView(); $('#view').scrollTop = 0; return; }

  const chip = e.target.closest('[data-search]');
  if (chip) { rememberSearch(chip.dataset.search); location.hash = '#/search/' + enc(chip.dataset.search); return; }
  if (e.target.closest('[data-clear-searches]')) { localStorage.removeItem('st.searches'); renderView(); return; }
  if (e.target.closest('[data-show-keys]')) { $('#keysModal').hidden = false; return; }
  if (e.target.closest('[data-sign-out]')) return signOut();

  const nav = e.target.closest('.nav-item');
  if (nav) {
    location.hash = nav.dataset.view === 'search' ? '#/search/' + enc(searchState.q) : '#/' + (nav.dataset.view === 'home' ? '' : nav.dataset.view);
    if (nav.dataset.view === 'search') setTimeout(() => $('#searchInput').focus());
    return;
  }

  const listAct = e.target.closest('[data-act-list]');
  if (listAct) {
    const ts = listFromKey(listAct.dataset.listKey);
    if (listAct.dataset.actList === 'play') playList(ts, 0, { shuffle: false });
    if (listAct.dataset.actList === 'shuffle') playList(ts, null, { shuffle: true });
    if (listAct.dataset.actList === 'queue-all') addToQueue(ts);
    return;
  }
  if (e.target.closest('[data-radio-recent]') && lib.recent[0]) return startRadio(lib.recent[0]);
  if (e.target.closest('[data-artist-radio]') && artistState.songs?.[0]) return startRadio(artistState.songs[0]);
  if (e.target.closest('[data-show-all]')) { artistState.showAll = true; return renderView(); }
  if (e.target.closest('[data-save-album]')) {
    const name = await ask('Save as playlist', albumState.title);
    if (name) { const p = newPlaylist(name, albumState.tracks); toast(`Saved ${name}`); location.hash = '#/playlist/' + p.id; }
    return;
  }

  const plAct = e.target.closest('[data-pl-act]');
  if (plAct) {
    const p = getPlaylist(route.id);
    if (plAct.dataset.plAct === 'rename') {
      const name = await ask('Rename playlist', p.name);
      if (name) { p.name = name; saveLib(); refresh(); }
    } else if (plAct.dataset.plAct === 'delete') {
      const at = lib.playlists.indexOf(p);
      lib.playlists.splice(at, 1);
      saveLib(); location.hash = '#/';
      toast(`Deleted “${p.name}”`, () => { lib.playlists.splice(at, 0, p); saveLib(); location.hash = '#/playlist/' + p.id; });
    }
    return;
  }
  if (e.target.closest('[data-clear-queue]')) {
    const before = { queue: S.queue.slice(), original: S.original && S.original.slice() };
    S.queue = S.queue.slice(0, S.index + 1);
    if (S.original) S.original = S.queue.slice();
    refresh(); persistPlayer();
    toast('Queue cleared', () => { S.queue = before.queue; S.original = before.original; refresh(); persistPlayer(); });
    return;
  }

  const act = e.target.closest('[data-act]');
  const row = e.target.closest('.track');
  const tl = e.target.closest('.tracks');
  if (!act || !row || !tl) return;
  const key = tl.dataset.list, i = +row.dataset.i;
  const ctx = JSON.parse(tl.dataset.ctx || '{}');
  const ts = listFromKey(key);
  const track = ts[i];
  const a = act.dataset.act;
  if (a === 'play') {
    if (ctx.name === 'upnext') jumpTo(S.index + 1 + i);
    else if (ctx.name === 'queue-now') togglePlay();
    else if (current()?.id === track.id && ctx.name !== 'search') togglePlay();
    else if (ctx.name === 'search') { rememberSearch(searchState.q); playList([track, ...ts.filter((_, j) => j !== i)], 0); } // play song, then other results
    else playList(ts, i);
  }
  if (a === 'like') toggleLike(track);
  if (a === 'more') { const r = act.getBoundingClientRect(); trackMenu({ clientX: e.clientX || r.left, clientY: e.clientY || r.bottom }, track, ctx, i); }
  if (a === 'unqueue') removeFromQueue(S.index + 1 + i);
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'discordToggle') {
    localStorage.setItem('st.discord', e.target.checked ? 'on' : 'off');
    toast(e.target.checked ? 'Discord status on' : 'Discord status off');
    reportNow(true);
  }
  if (e.target.id === 'autoplayToggle') {
    S.autoplay = e.target.checked;
    toast(S.autoplay ? 'Autoplay on' : 'Autoplay off');
    persistPlayer();
    if (S.autoplay && S.index >= S.queue.length - 2) extendWithRadio();
  }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'discordAppForm') return;
  e.preventDefault();
  const appId = ($('#discordAppInput')?.value || '').trim();
  try {
    const r = await fetch('/api/discord', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || 'Could not save Application ID'); return; }
    if (ME) ME.discord = j.discord;
    toast(appId ? 'Discord Application ID saved' : 'Discord Application ID cleared');
    reportNow(true);
    setTimeout(() => {
      api('/api/me').then((m) => { ME = m; if (route.name === 'settings') renderView(); }).catch(() => {});
    }, 900);
    if (route.name === 'settings') renderView();
  } catch { toast("Couldn't reach the server"); }
});

document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.track'), tl = e.target.closest('.tracks');
  if (!row || !tl) return;
  e.preventDefault();
  trackMenu(e, listFromKey(tl.dataset.list)[+row.dataset.i], JSON.parse(tl.dataset.ctx || '{}'), +row.dataset.i);
});

/* Drag & drop: reorder playlist rows, or drop any song onto a sidebar playlist */
let drag = null;
document.addEventListener('dragstart', (e) => {
  const row = e.target.closest?.('.track'), tl = e.target.closest?.('.tracks');
  if (!row || !tl) return;
  const key = tl.dataset.list;
  drag = { key, i: +row.dataset.i, track: listFromKey(key)[+row.dataset.i] };
  row.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'copyMove';
  e.dataTransfer.setData('text/plain', drag.track.title);
});
document.addEventListener('dragend', () => { document.querySelectorAll('.dragging,.drag-over,.drop').forEach((n) => n.classList.remove('dragging', 'drag-over', 'drop')); drag = null; });
document.addEventListener('dragover', (e) => {
  if (!drag) return;
  const pl = e.target.closest('.pl-link');
  const row = e.target.closest('.tracks[data-list="pl"] .track');
  if (pl || (row && drag.key === 'pl')) {
    e.preventDefault();
    document.querySelectorAll('.drag-over,.drop').forEach((n) => n.classList.remove('drag-over', 'drop'));
    (pl || row).classList.add(pl ? 'drop' : 'drag-over');
  }
});
document.addEventListener('drop', (e) => {
  if (!drag) return;
  const pl = e.target.closest('.pl-link');
  const row = e.target.closest('.tracks[data-list="pl"] .track');
  e.preventDefault();
  if (pl) addToPlaylist(pl.dataset.pid, [drag.track]);
  else if (row && drag.key === 'pl') {
    const p = getPlaylist(route.id);
    const to = +row.dataset.i;
    const [m] = p.tracks.splice(drag.i, 1);
    p.tracks.splice(to > drag.i ? to - 1 : to, 0, m);
    saveLib(); refresh();
  }
});

/* Search box */
let typeTimer;
$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  clearTimeout(typeTimer);
  $('#searchInput').blur();
  rememberSearch($('#searchInput').value);
  location.hash = '#/search/' + enc($('#searchInput').value.trim());
});
$('#searchInput').addEventListener('input', (e) => {
  clearTimeout(typeTimer);
  const q = e.target.value.trim();
  typeTimer = setTimeout(() => { if (q.length > 1) { history.replaceState(null, '', '#/search/' + enc(q)); parseRoute(); } }, 550);
});
$('#backBtn').onclick = () => history.back();

/* Player bar */
$('#playBtn').onclick = togglePlay;
$('#nextBtn').onclick = () => next();
$('#prevBtn').onclick = prev;
$('#shuffleBtn').onclick = toggleShuffle;
$('#repeatBtn').onclick = cycleRepeat;
$('#pLike').onclick = (e) => { e.stopPropagation(); toggleLike(current()); };
$('#newPlaylist').onclick = async () => { const p = await createPlaylist(); if (p) location.hash = '#/playlist/' + p.id; };
$('#importBtn').onclick = openImport;
$('#pTrack').onclick = (e) => { if (!e.target.closest('#pLike')) openSheet(); };
$('#npClose').onclick = closeSheet;
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--nav-h', $('.sidebar').offsetHeight + 'px');
  document.documentElement.style.setProperty('--player-h', $('.player').offsetHeight + 'px');
}).observe(document.body);
$('#lyricsBtn').onclick = () => { setTab(S.tab === 'lyrics' ? 'upnext' : 'lyrics'); openSheet(); };
document.querySelectorAll('.np-tab').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });

const seek = $('#seek');
seek.addEventListener('input', () => {
  seeking = true;
  const dur = P.duration() || current()?.duration || 0;
  $('#tCur').textContent = fmt((seek.value / 1000) * dur);
  seek.style.setProperty('--p', `${seek.value / 10}%`);
});
seek.addEventListener('change', () => {
  P.seek((seek.value / 1000) * (P.duration() || current()?.duration || 0));
  seeking = false;
});

// hover the seek bar to preview the time you'd jump to
const seekTip = document.createElement('div');
seekTip.className = 'seek-tip';
seek.parentElement.appendChild(seekTip);
seek.addEventListener('mousemove', (e) => {
  if (current()?.live) return;
  const r = seek.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  const dur = P.duration() || current()?.duration || 0;
  if (!dur) return;
  seekTip.textContent = fmt(f * dur);
  seekTip.style.left = `${seek.offsetLeft + f * r.width}px`;
  seekTip.classList.add('show');
});
seek.addEventListener('mouseleave', () => seekTip.classList.remove('show'));

document.addEventListener('error', (e) => {
  if (e.target?.tagName === 'IMG' && e.target.src && e.target.src !== FALLBACK_ART) e.target.src = FALLBACK_ART;
}, true);

// phone: swipe the now-playing sheet down to close it
(() => {
  const panel = $('.nowpanel');
  let y0 = null, dy = 0;
  panel.addEventListener('touchstart', (e) => {
    if (!document.body.classList.contains('np-open') || !e.target.closest('.np-sheet-head, .np-art-wrap, .np-meta')) return;
    y0 = e.touches[0].clientY; dy = 0; panel.style.transition = 'none';
  }, { passive: true });
  panel.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    panel.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  panel.addEventListener('touchend', () => {
    if (y0 === null) return;
    panel.style.transition = ''; panel.style.transform = '';
    if (dy > 90) closeSheet();
    y0 = null;
  });
})();

$('#keysModal').addEventListener('mousedown', (e) => { if (e.target.id === 'keysModal' || e.target.closest('[data-close-keys]')) $('#keysModal').hidden = true; });

const vol = $('#volume');
function applyVolume() {
  setRange(vol, S.muted ? 0 : S.volume);
  P.volume(S.volume, S.muted);
  $('#muteBtn').style.opacity = S.muted || S.volume === 0 ? 0.5 : 1;
}
vol.addEventListener('input', () => { S.volume = +vol.value; S.muted = false; applyVolume(); persistPlayer(); });
$('#muteBtn').onclick = () => { S.muted = !S.muted; applyVolume(); persistPlayer(); };

/* Keyboard shortcuts */
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input:not([type=range]):not([type=checkbox]), textarea') || !$('#modal').hidden || !$('#importModal').hidden) {
    if (e.key === 'Escape') { e.target.blur(); if (!$('#importModal').hidden) $('#importCancel').click(); }
    return;
  }
  if (e.key === 'Escape') { closeMenu(); closeSheet(); $('#keysModal').hidden = true; }
  if (e.key === '?') { $('#keysModal').hidden = !$('#keysModal').hidden; return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); togglePlay(); }
  else if (k === '/') { e.preventDefault(); $('#searchInput').focus(); }
  else if (e.key === 'ArrowRight' && e.shiftKey) next();
  else if (e.key === 'ArrowLeft' && e.shiftKey) prev();
  else if (e.key === 'ArrowRight') P.seek(P.time() + 10);
  else if (e.key === 'ArrowLeft') P.seek(Math.max(0, P.time() - 10));
  else if (k === 's') toggleShuffle();
  else if (k === 'r') cycleRepeat();
  else if (k === 'm') $('#muteBtn').click();
  else if (k === 'l') toggleLike(current());
  else if (k === 'y') $('#lyricsBtn').click();
});

/* ---------------- Boot ---------------- */
(async function boot() {
  try {
    const r = await fetch('/api/me');
    if (r.status === 401 || r.status === 429) { showLogin(r.status === 429 ? (await r.json()).error : ''); return; }
    ME = await r.json();
  } catch { toast("Can't reach the server"); return; }
  // a different account on this device: don't carry over the last person's queue and searches
  if (localStorage.getItem('st.user') !== ME.user) {
    ['st.player', 'st.searches'].forEach((k) => localStorage.removeItem(k));
    localStorage.setItem('st.user', ME.user);
  }
  resumePos = restorePlayer();
  applyVolume();
  setTab(S.tab);
  try {
    lib = { liked: [], playlists: [], recent: [], ...(await api('/api/library')) };
    // tidy titles saved by older versions: "Artist - Song (Official Video)" -> "Song"
    let changed = false;
    const tidy = (t) => {
      const before = t.title;
      t.title = t.title.replace(/\p{Extended_Pictographic}|️/gu, '').replace(/\s*[(\[]([^)\]]*)[)\]]/g, (m, inner) => {
        const parts = inner.split(/\s*[\/,|]\s*/).filter((p) => !/official|lyric|video|visuali[sz]er|^audio$|^hd$|^hq$|^4k$/i.test(p) || /remix|live|feat|ft\./i.test(p));
        return parts.length ? ` (${parts.join(' / ')})` : '';
      }).replace(/\s{2,}/g, ' ').trim();
      const prefix = t.artist + ' - ';
      if (t.title.toLowerCase().startsWith(prefix.toLowerCase())) t.title = t.title.slice(prefix.length).trim();
      if (t.title !== before) changed = true;
    };
    [lib.liked, lib.recent, ...lib.playlists.map((p) => p.tracks)].forEach((ts) => ts.forEach(tidy));
    if (changed) saveLib();
    changed = false;
    [S.queue, S.original || []].forEach((ts) => ts.forEach(tidy));
    if (changed) persistPlayer(resumePos);
  } catch { toast('Could not load your library'); }
  if (current()) loadCurrent(false, resumePos); // cue where you left off (paused)
  parseRoute();
  if (isPhone()) return; // the addresses are for opening Sourcetify on other devices
  api('/api/info').then((i) => { phoneUrls = i.lan || []; publicUrl = i.public; renderSidebar(); }).catch(() => {});
})();
