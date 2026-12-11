'use strict';

/**
 * Pulsewave server
 * ----------------
 * A tiny Express backend that shells out to yt-dlp (+ ffmpeg) so the
 * mobile web app can:
 *   - search YouTube by typing a video / song name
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

// ---------- search ----------
const searchCache = new Map(); // key -> { at, items }
const SEARCH_TTL = 2 * 60 * 1000;

app.get('/api/search', rateLimit({ windowMs: 60000, max: 40 }), async (req, res) => {
  const q = String(req.query.q || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!q) return res.status(400).json({ error: 'Type a song or video name to search.' });
  const n = Math.min(30, Math.max(1, parseInt(req.query.n, 10) || 20));
  const key = `${q.toLowerCase()}|${n}`;

  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return res.json({ query: q, items: hit.items });

  try {
    const out = await run(
      YTDLP,
      [...baseArgs(), '--flat-playlist', '--dump-json', '--ignore-errors', `ytsearch${n}:${q}`],
      { timeout: 45000 }
    );
    const items = [];
    for (const line of out.split('\n')) {
      if (!line.trim()) continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (!j || !ID_RE.test(j.id || '')) continue;
      items.push({
        id: j.id,
        title: j.title || 'Untitled',
        channel: j.channel || j.uploader || '',
        duration: Number(j.duration) || 0,
        durationText: fmtDuration(j.duration),
        views: Number(j.view_count) || 0,
        thumb: `https://i.ytimg.com/vi/${j.id}/hqdefault.jpg`,
      });
    }
    searchCache.set(key, { at: Date.now(), items });
    if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value);
    res.json({ query: q, items });
  } catch (e) {
    if (e.code === 'ENOENT') {
      return res.status(503).json({ error: 'yt-dlp is not installed on the server.', code: 'NO_YTDLP' });
    }
    if (e.code === 'ETIMEDOUT') return res.status(504).json({ error: 'YouTube took too long to answer. Try again.' });
    res.status(502).json({ error: friendlyError(e.stderr || e.message).replace(/^Download failed: /, 'Search failed: ') });
  }
});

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
