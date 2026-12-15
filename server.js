'use strict';

/**
 * Pulsewave server
 * ----------------
 * A tiny Express backend that shells out to yt-dlp (+ ffmpeg) so the
 * mobile web app can:
 *   - search YouTube and fill the home feed, channel pages and "Up next"
 *   - load video details (the video itself plays in YouTube's own embedded player)
 *   - download the result as MP3 (audio) or MP4 (video)
 *   - show live download progress over Server-Sent Events
 *
 * Only argument arrays are passed to child processes (never a shell string),
 * and YouTube ids / formats are validated, so user input can't inject commands.
 */

const express = require('express');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Optional settings file: KEY=value lines in ./.env. Real environment variables always win.
(function loadDotEnv() {
  try {
    const text = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
  } catch {
    /* no .env file: that is fine */
  }
})();
const account = require('./account');
const social = require('./social');

// ---------- config ----------
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0'; // use 127.0.0.1 to keep it private to this device
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const DOWNLOAD_DIR = path.resolve(process.env.DOWNLOAD_DIR || path.join(__dirname, 'downloads'));
const MAX_CONCURRENT = Math.max(1, Number(process.env.MAX_CONCURRENT || 2));
const MAX_ACTIVE_PER_IP = Number(process.env.MAX_ACTIVE_PER_IP || 4);
const FILE_TTL_MS = Number(process.env.FILE_TTL_MIN || 30) * 60 * 1000;
const COOKIES = process.env.YTDLP_COOKIES || ''; // optional path to a cookies.txt
const EXTRA_ARGS = (process.env.YTDLP_EXTRA_ARGS || '').split(' ').filter(Boolean);

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const MP3_QUALITIES = ['128', '192', '320'];
const MP4_QUALITIES = ['360', '480', '720', '1080'];

fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

// ---------- small helpers ----------
function run(cmd, args, { timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    let settled = false;
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      settle(reject, Object.assign(new Error('The request timed out.'), { code: 'ETIMEDOUT' }));
    }, timeout);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => settle(reject, e));
    p.on('close', (code) => {
      // With --ignore-errors yt-dlp may exit non-zero but still print results.
      if (code === 0 || out.trim()) return settle(resolve, out);
      const last = err.trim().split('\n').filter(Boolean).pop() || 'Command failed';
      settle(reject, Object.assign(new Error(last), { code: 'EXIT', stderr: err }));
    });
  });
}

function fmtDuration(sec) {
  sec = Math.round(Number(sec) || 0);
  if (!sec) return 'LIVE';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function friendlyError(raw = '') {
  const m = String(raw).toLowerCase();
  if (m.includes('ffmpeg') || m.includes('ffprobe')) {
    if (m.includes('not found') || m.includes('not installed') || m.includes('no such file')) {
      return 'ffmpeg is missing on the server (needed to make MP3/MP4 files).';
    }
  }
  if (m.includes('not a bot') || m.includes('sign in to confirm')) {
    return 'YouTube wants the server to prove it is not a bot. Try again later or add cookies (see README).';
  }
  if (m.includes('private video')) return 'This video is private.';
  if (m.includes('members-only') || m.includes('members only')) return 'This video is for channel members only.';
  if (m.includes('confirm your age') || m.includes('age-restricted') || m.includes('age restricted')) {
    return 'This video is age-restricted. Add cookies from a signed-in account (see README).';
  }
  if (m.includes('video unavailable') || m.includes('not available') || m.includes('been removed')) {
    return 'This video is unavailable.';
  }
  if (m.includes('429') || m.includes('too many requests')) {
    return 'YouTube is rate-limiting the server. Wait a minute and retry.';
  }
  if (m.includes('live event') || m.includes('is live')) return 'Live streams cannot be downloaded.';
  return `Download failed: ${String(raw).replace(/^ERROR:\s*/i, '').slice(0, 140)}`;
}

// ---------- yt-dlp capabilities (detected once at startup) ----------
const caps = { jsRuntimes: false, ready: false };
async function detectCaps() {
  try {
    const help = await run(YTDLP, ['--help'], { timeout: 20000 });
    caps.jsRuntimes = /--js-runtimes/.test(help);
  } catch {
    /* yt-dlp missing – /api/health will report it */
  }
  caps.ready = true;
}

function baseArgs() {
  const a = ['--no-warnings', '--no-colors', '--no-playlist'];
  if (caps.jsRuntimes) a.push('--js-runtimes', 'node');
  if (COOKIES) a.push('--cookies', COOKIES);
  if (process.env.FFMPEG_PATH) a.push('--ffmpeg-location', FFMPEG);
  return a.concat(EXTRA_ARGS);
}

// ---------- tiny in-memory rate limiter ----------
function rateLimit({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const now = Date.now();
    const rec = hits.get(req.ip);
    if (!rec || now - rec.start > windowMs) {
      hits.set(req.ip, { start: now, count: 1 });
      return next();
    }
    if (++rec.count > max) {
      res.set('Retry-After', String(Math.ceil((rec.start + windowMs - now) / 1000)));
      return res.status(429).json({ error: 'Slow down a little – too many requests.' });
    }
    next();
  };
}

// ---------- app ----------
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));

// ---------- health ----------
let healthCache = { at: 0, data: null };
async function probe(cmd, args) {
  try {
    const out = await run(cmd, args, { timeout: 10000 });
    return { ok: true, version: out.split('\n')[0].trim() };
  } catch {
    return { ok: false };
  }
}
app.get('/api/health', async (_req, res) => {
  if (Date.now() - healthCache.at > 60000 || !healthCache.data) {
    const [ytdlp, ffmpeg] = await Promise.all([probe(YTDLP, ['--version']), probe(FFMPEG, ['-version'])]);
    healthCache = { at: Date.now(), data: { ytdlp, ffmpeg, ttlMin: FILE_TTL_MS / 60000 } };
  }
  res.json(healthCache.data);
});

// ---------- YouTube lookups (search, home feed, video info, related, channel) ----------
const CH_RE = /^UC[A-Za-z0-9_-]{22}$/;

// Small in-memory cache that also shares one lookup between people asking for the same thing.
const memo = new Map(); // key -> { at, value } | { pending }
function cached(key, ttl, fn) {
  const hit = memo.get(key);
  if (hit) {
    if (hit.pending) return hit.pending;
    if (Date.now() - hit.at < ttl) return Promise.resolve(hit.value);
  }
  const pending = fn().then(
    (value) => {
      memo.set(key, { at: Date.now(), value });
      while (memo.size > 300) memo.delete(memo.keys().next().value);
      return value;
    },
    (e) => {
      memo.delete(key);
      throw e;
    }
  );
  memo.set(key, { pending });
  return pending;
}

// store a value that is already known (for example a logo that came with a channel page)
function prime(key, value) {
  memo.set(key, { at: Date.now(), value });
}

function parseJsonLines(out) {
  const rows = [];
  for (const line of String(out).split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* skip anything that is not JSON */
    }
  }
  return rows;
}

function toItem(j) {
  if (!j || !ID_RE.test(j.id || '')) return null;
  return {
    id: j.id,
    title: j.title || 'Untitled',
    channel: j.channel || j.uploader || '',
    channelId: CH_RE.test(j.channel_id || '') ? j.channel_id : '',
    duration: Number(j.duration) || 0,
    durationText: fmtDuration(j.duration),
    views: Number(j.view_count) || 0,
    thumb: `https://i.ytimg.com/vi/${j.id}/hqdefault.jpg`,
  };
}

function uniqueItems(list) {
  const seen = new Set();
  return list.filter((it) => it && !seen.has(it.id) && seen.add(it.id));
}

async function ytSearch(q, n) {
  const out = await run(
    YTDLP,
    [...baseArgs(), '--flat-playlist', '--dump-json', '--ignore-errors', `ytsearch${n}:${q}`],
    { timeout: 45000 }
  );
  return uniqueItems(parseJsonLines(out).map(toItem));
}

function sendYtError(res, e, verb) {
  if (e.code === 'ENOENT') {
    return res.status(503).json({ error: 'yt-dlp is not installed on the server.', code: 'NO_YTDLP' });
  }
  if (e.code === 'ETIMEDOUT') return res.status(504).json({ error: 'YouTube took too long to answer. Try again.' });
  const lastLine = String(e.stderr || e.message).trim().split('\n').filter(Boolean).pop() || '';
  res.status(502).json({ error: friendlyError(lastLine).replace(/^Download failed: /, `${verb}: `) });
}

const cleanText = (v, max) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, max);
const clampInt = (v, min, max, dflt) => Math.min(max, Math.max(min, parseInt(v, 10) || dflt));

// search
app.get('/api/search', rateLimit({ windowMs: 60000, max: 40 }), async (req, res) => {
  const q = cleanText(req.query.q, 120);
  if (!q) return res.status(400).json({ error: 'Type a song or video name to search.' });
  const n = clampInt(req.query.n, 1, 50, 20);
  try {
    const items = await cached(`search|${q.toLowerCase()}|${n}`, 2 * 60 * 1000, () => ytSearch(q, n));
    res.json({ query: q, items });
  } catch (e) {
    sendYtError(res, e, 'Search failed');
  }
});

// home feed: YouTube no longer offers a public "trending" list, so each category is a fresh search
const FEEDS = {
  all: ['popular videos today', 'new songs this week', 'latest news today'],
  music: ['new songs this week', 'latest Hindi songs'],
  gaming: ['gaming highlights this week'],
  news: ['latest news today'],
  podcasts: ['podcast full episode'],
  sports: ['sports highlights today'],
  comedy: ['stand up comedy special'],
  tech: ['latest tech reviews'],
  cooking: ['easy recipes to cook at home'],
  movies: ['new movie trailers'],
};

app.get('/api/feed', rateLimit({ windowMs: 60000, max: 30 }), async (req, res) => {
  const cat = String(req.query.cat || 'all');
  if (!Object.prototype.hasOwnProperty.call(FEEDS, cat)) return res.status(400).json({ error: 'Unknown category.' });
  const n = clampInt(req.query.n, 6, 48, 18);
  try {
    const items = await cached(`feed|${cat}|${n}`, 15 * 60 * 1000, async () => {
      const queries = FEEDS[cat];
      const per = Math.ceil(n / queries.length);
      const settled = await Promise.allSettled(queries.map((q) => ytSearch(q, per)));
      const lists = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
      if (!lists.length) throw settled[0].reason;
      const mixed = [];
      for (let i = 0; i < per; i++) for (const l of lists) if (l[i]) mixed.push(l[i]); // take turns between queries
      return uniqueItems(mixed).slice(0, n);
    });
    res.json({ cat, items });
  } catch (e) {
    sendYtError(res, e, 'Could not load videos');
  }
});

// details for the watch page
async function ytInfo(id) {
  const out = await run(
    YTDLP,
    [...baseArgs(), '--dump-json', '--skip-download', '--ignore-no-formats-error', `https://www.youtube.com/watch?v=${id}`],
    { timeout: 45000 }
  );
  const j = parseJsonLines(out)[0];
  if (!j) throw Object.assign(new Error('Video unavailable'), { code: 'EXIT' });
  const d = String(j.upload_date || '');
  return {
    id,
    title: j.title || 'Untitled',
    channel: j.channel || j.uploader || '',
    channelId: CH_RE.test(j.channel_id || '') ? j.channel_id : '',
    subscribers: Number(j.channel_follower_count) || 0,
    views: Number(j.view_count) || 0,
    likes: Number(j.like_count) || 0,
    uploadDate: /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : '',
    duration: Number(j.duration) || 0,
    durationText: fmtDuration(j.duration),
    isLive: !!j.is_live,
    description: String(j.description || '').slice(0, 5000),
  };
}

app.get('/api/video/:id', rateLimit({ windowMs: 60000, max: 60 }), async (req, res) => {
  const id = req.params.id;
  if (!ID_RE.test(id)) return res.status(400).json({ error: 'That video id looks invalid.' });
  try {
    res.json(await cached(`info|${id}`, 30 * 60 * 1000, () => ytInfo(id)));
  } catch (e) {
    sendYtError(res, e, 'Could not load details');
  }
});

// "Up next": videos with a similar title
function seedFromTitle(title) {
  const t = String(title)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(official|music video|lyric video|lyrics|full video|video song|hd|4k|audio)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
  return t || String(title).slice(0, 80);
}

app.get('/api/related', rateLimit({ windowMs: 60000, max: 40 }), async (req, res) => {
  const id = String(req.query.id || '');
  const q = cleanText(req.query.q, 160);
  if (!ID_RE.test(id)) return res.status(400).json({ error: 'That video id looks invalid.' });
  if (!q) return res.status(400).json({ error: 'Missing the video title.' });
  try {
    const items = await cached(`related|${id}`, 30 * 60 * 1000, () => ytSearch(seedFromTitle(q), 20));
    res.json({ id, items: items.filter((it) => it.id !== id).slice(0, 18) });
  } catch (e) {
    sendYtError(res, e, 'Could not load suggestions');
  }
});

// a channel's newest videos (+ its logo and subscriber count)
function pickAvatar(thumbs) {
  if (!Array.isArray(thumbs)) return '';
  const list = thumbs.filter((t) => t && typeof t.url === 'string');
  const t = list.find((x) => x.id === 'avatar_uncropped')
    || list.find((x) => /avatar/i.test(String(x.id || '')))
    || list.find((x) => x.width && x.width === x.height);
  return t ? account.safeImage(t.url) : '';
}

async function ytChannel(id, n) {
  const out = await run(
    YTDLP,
    [...baseArgs(), '--flat-playlist', '-J', '--ignore-errors', '--playlist-end', String(n),
      `https://www.youtube.com/channel/${id}/videos`],
    { timeout: 60000 }
  );
  let j = null;
  try {
    j = JSON.parse(out);
  } catch {
    /* handled below */
  }
  if (!j || typeof j !== 'object') throw Object.assign(new Error('Channel unavailable'), { code: 'EXIT' });
  const rows = Array.isArray(j.entries) ? j.entries : [];
  const name = cleanText(j.channel || j.uploader || j.playlist_channel || rows.map((r) => r && (r.channel || r.uploader)).find(Boolean) || '', 100);
  const items = uniqueItems(rows.map(toItem)).map((it) => ({ ...it, channel: it.channel || name, channelId: it.channelId || id }));
  const data = { id, name, avatar: pickAvatar(j.thumbnails), subscribers: Number(j.channel_follower_count) || 0, items };
  prime(`avatar|${id}`, { id, name, avatar: data.avatar, subscribers: data.subscribers });
  return data;
}

app.get('/api/channel/:id', rateLimit({ windowMs: 60000, max: 30 }), async (req, res) => {
  const id = req.params.id;
  if (!CH_RE.test(id)) return res.status(400).json({ error: 'That channel id looks invalid.' });
  const n = clampInt(req.query.n, 1, 50, 24);
  try {
    res.json(await cached(`channel|${id}|${n}`, 10 * 60 * 1000, () => ytChannel(id, n)));
  } catch (e) {
    sendYtError(res, e, 'Could not load the channel');
  }
});

// just the logo + name of a channel (cheap: one video is fetched with it)
app.get('/api/avatar/:id', rateLimit({ windowMs: 60000, max: 80 }), async (req, res) => {
  const id = req.params.id;
  if (!CH_RE.test(id)) return res.status(400).json({ error: 'That channel id looks invalid.' });
  try {
    res.json(await cached(`avatar|${id}`, 24 * 60 * 60 * 1000, async () => {
      const c = await ytChannel(id, 1);
      return { id, name: c.name, avatar: c.avatar, subscribers: c.subscribers };
    }));
  } catch (e) {
    sendYtError(res, e, 'Could not load the channel');
  }
});

// Shorts. YouTube has no public Shorts feed, so these are searches for short vertical videos on a topic.
const SHORT_TOPICS = ['funny moments', 'music', 'gaming', 'cooking', 'tech', 'sports', 'travel', 'cricket', 'dance', 'science', 'cars', 'animals', 'comedy', 'art', 'movies'];
const SHORT_FLAVOURS = ['', 'best', 'new', 'viral', 'trending', 'compilation'];
async function ytShorts(topic, n) {
  let items = [];
  try {
    const url = `https://www.youtube.com/results?${new URLSearchParams({ search_query: `${topic} #shorts`, sp: 'EgIYAQ==' })}`;
    const out = await run(
      YTDLP,
      [...baseArgs(), '--flat-playlist', '--dump-json', '--ignore-errors', '--playlist-end', String(n * 3), url],
      { timeout: 45000 }
    );
    items = uniqueItems(parseJsonLines(out).map(toItem));
  } catch (e) {
    if (e.code === 'ENOENT') throw e;
    /* fall through to the plain search */
  }
  let shorts = items.filter((it) => it.duration > 0 && it.duration <= 70);
  if (shorts.length < 4) {
    const more = await ytSearch(`${topic} #shorts`, n * 3);
    shorts = uniqueItems([...shorts, ...more.filter((it) => it.duration > 0 && it.duration <= 70)]);
  }
  return shorts.slice(0, n);
}

app.get('/api/shorts', rateLimit({ windowMs: 60000, max: 30 }), async (req, res) => {
  const p = clampInt(req.query.p, 0, 500, 0);
  const asked = cleanText(req.query.q, 60);
  const n = clampInt(req.query.n, 4, 20, 12);
  // each page asks for something a little different, so scrolling on keeps finding new videos
  const flavour = asked
    ? SHORT_FLAVOURS[p % SHORT_FLAVOURS.length]
    : SHORT_FLAVOURS[Math.floor(p / SHORT_TOPICS.length) % SHORT_FLAVOURS.length];
  const topic = [asked || SHORT_TOPICS[p % SHORT_TOPICS.length], flavour].filter(Boolean).join(' ');
  try {
    const items = await cached(`shorts|${topic.toLowerCase()}|${n}`, 10 * 60 * 1000, () => ytShorts(topic, n));
    res.json({ p, topic, items });
  } catch (e) {
    sendYtError(res, e, 'Could not load Shorts');
  }
});

// search-as-you-type suggestions (fails quietly: the app still works without them)
const SUGGEST_URL = process.env.SUGGEST_URL || 'https://suggestqueries.google.com/complete/search';
app.get('/api/suggest', rateLimit({ windowMs: 60000, max: 150 }), async (req, res) => {
  const q = cleanText(req.query.q, 80);
  if (q.length < 2) return res.json({ q, items: [] });
  try {
    const items = await cached(`suggest|${q.toLowerCase()}`, 5 * 60 * 1000, async () => {
      const u = new URL(SUGGEST_URL);
      u.search = new URLSearchParams({ client: 'firefox', ds: 'yt', q }).toString();
      const r = await fetch(u, { signal: AbortSignal.timeout(3500), headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) throw new Error(`suggest ${r.status}`);
      const j = await r.json();
      return Array.isArray(j) && Array.isArray(j[1]) ? j[1].filter((s) => typeof s === 'string').slice(0, 8) : [];
    });
    res.json({ q, items });
  } catch {
    res.json({ q, items: [] });
  }
});

account.register(app, { rateLimit });
social.register(app, { rateLimit });

// ---------- download jobs ----------
const jobs = new Map();
const queue = [];
let running = 0;

function publicJob(j) {
  return {
    id: j.id,
    vid: j.vid,
    type: j.type,
    quality: j.quality,
    status: j.status, // queued | downloading | processing | done | error
    stage: j.stage,
    percent: Math.round(j.percent * 10) / 10,
    speed: j.speed,
    eta: j.eta,
    filename: j.filename,
    size: j.size,
    error: j.error,
  };
}

function emit(job) {
  const payload = `data: ${JSON.stringify(publicJob(job))}\n\n`;
  const terminal = job.status === 'done' || job.status === 'error';
  for (const res of job.clients) {
    res.write(payload);
    if (terminal) res.end();
  }
  if (terminal) job.clients.clear();
}

function cleanJobFiles(job) {
  try {
    for (const f of fs.readdirSync(DOWNLOAD_DIR)) {
      if (f.startsWith(`${job.id}__`)) fs.rmSync(path.join(DOWNLOAD_DIR, f), { force: true });
    }
  } catch {
    /* ignore */
  }
}

function startJob(job) {
  return new Promise((resolve) => {
    job.status = 'downloading';
    job.stage = 'Starting…';
    emit(job);

    const outTpl = path.join(DOWNLOAD_DIR, `${job.id}__%(title).120B.%(ext)s`);
    const args = [
      ...baseArgs(),
      '--newline',
      '--windows-filenames',
      '--no-mtime',
      '--progress-template',
      'download:PWP|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
      '-o',
      outTpl,
    ];

    if (job.type === 'mp3') {
      args.push(
        '-f', 'bestaudio/best',
        '-x', '--audio-format', 'mp3',
        '--audio-quality', `${job.quality}K`,
        '--embed-metadata',
        '--embed-thumbnail', '--convert-thumbnails', 'jpg'
      );
    } else {
      args.push(
        '-f', 'bv*+ba/b',
        '-S', `res:${job.quality},vcodec:h264,acodec:aac`,
        '--merge-output-format', 'mp4',
        '--embed-metadata'
      );
    }
    args.push(`https://www.youtube.com/watch?v=${job.vid}`);

    let totalStreams = 1;
    let streamIdx = 0;
    let lastErr = '';
    let buf = '';

    const proc = spawn(YTDLP, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    job.proc = proc;

    const onLine = (raw) => {
      const line = raw.trim();
      if (!line) return;

      if (line.startsWith('PWP|')) {
        const [, p, s, e] = line.split('|');
        const pct = parseFloat(String(p).replace('%', ''));
        if (!Number.isNaN(pct)) {
          const overall = ((Math.max(streamIdx, 1) - 1 + pct / 100) / totalStreams) * 100;
          job.percent = Math.max(job.percent, Math.min(overall, 99));
        }
        job.speed = (s || '').trim().replace('Unknown B/s', '');
        job.eta = (e || '').trim().replace('Unknown', '');
        job.status = 'downloading';
        job.stage = 'Downloading';
        emit(job);
        return;
      }

      const fm = line.match(/Downloading \d+ format\(s\):\s*(.+)$/);
      if (fm) {
        totalStreams = Math.max(1, fm[1].split('+').length);
        return;
      }
      if (line.startsWith('[download] Destination:')) {
        streamIdx += 1;
        return;
      }
      if (/^\[(ExtractAudio|VideoConvertor)\]/.test(line)) {
        job.status = 'processing';
        job.stage = job.type === 'mp3' ? 'Converting to MP3' : 'Converting';
        job.percent = Math.max(job.percent, 99);
        job.speed = '';
        job.eta = '';
        emit(job);
        return;
      }
      if (/^\[(Merger|FixupM4a|FixupM3u8)/.test(line)) {
        job.status = 'processing';
        job.stage = 'Merging video + audio';
        job.percent = Math.max(job.percent, 99);
        job.speed = '';
        job.eta = '';
        emit(job);
        return;
      }
      if (/^\[(EmbedThumbnail|Metadata|FFmpegMetadata|ThumbnailsConvertor)/.test(line)) {
        job.status = 'processing';
        job.stage = 'Adding cover art & tags';
        emit(job);
        return;
      }
      if (/^ERROR:/i.test(line)) lastErr = line;
    };

    const feed = (chunk) => {
      buf += chunk.toString();
      const parts = buf.split(/\r?\n|\r/);
      buf = parts.pop();
      parts.forEach(onLine);
    };
    proc.stdout.on('data', feed);
    proc.stderr.on('data', feed);

    const fail = (msg) => {
      job.status = 'error';
      job.stage = 'Failed';
      job.error = msg;
      job.finishedAt = Date.now();
      cleanJobFiles(job);
      emit(job);
      resolve();
    };

    proc.on('error', (e) => {
      fail(e.code === 'ENOENT' ? 'yt-dlp is not installed on the server.' : `Could not start the downloader: ${e.message}`);
    });

    proc.on('close', (code) => {
      if (buf) onLine(buf);
      if (job.cancelled) return fail('Cancelled.');
      if (code !== 0) return fail(friendlyError(lastErr || `exit code ${code}`));

      const prefix = `${job.id}__`;
      const file = fs
        .readdirSync(DOWNLOAD_DIR)
        .find((f) => f.startsWith(prefix) && f.toLowerCase().endsWith(`.${job.type}`));
      if (!file) return fail('The download finished but no file was produced.');

      job.file = path.join(DOWNLOAD_DIR, file);
      job.filename = file.slice(prefix.length);
      job.size = fs.statSync(job.file).size;
      job.percent = 100;
      job.speed = '';
      job.eta = '';
      job.status = 'done';
      job.stage = 'Ready';
      job.finishedAt = Date.now();
      // remove leftover thumbnails etc.
      for (const f of fs.readdirSync(DOWNLOAD_DIR)) {
        if (f.startsWith(prefix) && f !== file) fs.rmSync(path.join(DOWNLOAD_DIR, f), { force: true });
      }
      emit(job);
      resolve();
    });
  });
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length) {
    const job = queue.shift();
    if (job.cancelled) continue;
    running += 1;
    startJob(job).finally(() => {
      running -= 1;
      pump();
    });
  }
}

app.post('/api/download', rateLimit({ windowMs: 10 * 60 * 1000, max: 40 }), (req, res) => {
  const { id, type } = req.body || {};
  if (!ID_RE.test(String(id || ''))) return res.status(400).json({ error: 'That video id looks invalid.' });
  if (type !== 'mp3' && type !== 'mp4') return res.status(400).json({ error: 'Choose MP3 or MP4.' });

  const allowed = type === 'mp3' ? MP3_QUALITIES : MP4_QUALITIES;
  const fallback = type === 'mp3' ? '192' : '720';
  const quality = allowed.includes(String(req.body.quality)) ? String(req.body.quality) : fallback;

  let active = 0;
  for (const j of jobs.values()) {
    if (j.ip === req.ip && (j.status === 'queued' || j.status === 'downloading' || j.status === 'processing')) active++;
  }
  if (active >= MAX_ACTIVE_PER_IP) {
    return res.status(429).json({ error: `You already have ${active} downloads running. Let one finish first.` });
  }

  const job = {
    id: crypto.randomBytes(12).toString('hex'),
    vid: id,
    type,
    quality,
    ip: req.ip,
    status: 'queued',
    stage: 'Queued',
    percent: 0,
    speed: '',
    eta: '',
    file: null,
    filename: null,
    size: 0,
    error: null,
    createdAt: Date.now(),
    finishedAt: 0,
    cancelled: false,
    proc: null,
    clients: new Set(),
  };
  jobs.set(job.id, job);
  queue.push(job);
  pump();
  res.status(202).json({ jobId: job.id, job: publicJob(job) });
});

app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Download not found (it may have expired).' });
  res.json(publicJob(job));
});

app.get('/api/jobs/:id/events', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Download not found (it may have expired).' });

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify(publicJob(job))}\n\n`);

  if (job.status === 'done' || job.status === 'error') return res.end();

  job.clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(ping);
    job.clients.delete(res);
  });
});

app.delete('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Not found.' });
  if (job.status === 'queued' || job.status === 'downloading' || job.status === 'processing') {
    job.cancelled = true;
    if (job.proc) job.proc.kill('SIGTERM');
    else {
      job.status = 'error';
      job.stage = 'Cancelled';
      job.error = 'Cancelled.';
      emit(job);
    }
  }
  res.json({ ok: true });
});

const MIME = { mp3: 'audio/mpeg', mp4: 'video/mp4' };
app.get('/api/files/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.status !== 'done' || !job.file || !fs.existsSync(job.file)) {
    return res.status(404).json({ error: 'That file has expired. Download it again.' });
  }
  res.type(MIME[job.type]);
  res.download(job.file, job.filename);
});

// ---------- static front-end ----------
app.use(
  express.static(path.join(__dirname, 'public'), {
    extensions: ['html'],
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

// ---------- housekeeping ----------
function sweep() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.finishedAt && now - job.finishedAt > FILE_TTL_MS) {
      cleanJobFiles(job);
      jobs.delete(id);
    } else if (!job.finishedAt && now - job.createdAt > 6 * 60 * 60 * 1000) {
      if (job.proc) job.proc.kill('SIGKILL');
    }
  }
  // orphans left from a previous run
  try {
    for (const f of fs.readdirSync(DOWNLOAD_DIR)) {
      const p = path.join(DOWNLOAD_DIR, f);
      if (now - fs.statSync(p).mtimeMs > FILE_TTL_MS) fs.rmSync(p, { force: true });
    }
  } catch {
    /* ignore */
  }
}
setInterval(sweep, 5 * 60 * 1000).unref();

// ---------- boot ----------
let server;
if (require.main === module) {
  sweep();
  detectCaps().then(() => {
    server = app.listen(PORT, HOST, () => {
      console.log(`\n  Pulsewave is live on http://localhost:${PORT}${HOST === '127.0.0.1' ? ' (this device only)' : ''}`);
      console.log(`     yt-dlp: ${YTDLP}${caps.jsRuntimes ? ' (js runtime: node)' : ''}`);
      console.log(`     files : ${DOWNLOAD_DIR} (auto-deleted after ${FILE_TTL_MS / 60000} min)\n`);
    });
  });
  const stop = () => {
    for (const j of jobs.values()) if (j.proc) j.proc.kill('SIGTERM');
    if (server) server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = app;
