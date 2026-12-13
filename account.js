'use strict';

/**
 * Google sign-in for Pulsewave (OAuth "device flow", read-only YouTube access).
 *
 * The person opens google.com/device on any screen, types a short code, and approves.
 * Pulsewave then keeps a refresh token in DATA_DIR/account.json (permissions 600) and can
 * read the signed-in person's name, picture and YouTube subscriptions. It can never post,
 * subscribe, rate or delete anything: the only YouTube scope asked for is youtube.readonly.
 *
 * You need your own Google Cloud client (see README). Nothing here works without
 * GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.
 */

const fs = require('fs');
const path = require('path');

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const OAUTH = (process.env.GOOGLE_OAUTH_URL || 'https://oauth2.googleapis.com').replace(/\/$/, '');
const API = (process.env.GOOGLE_API_URL || 'https://www.googleapis.com').replace(/\/$/, '');
const USERINFO = process.env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo';
const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly openid profile';
const ALLOW_REMOTE = process.env.ACCOUNT_ALLOW_REMOTE === '1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const FILE = path.join(DATA_DIR, 'account.json');

const configured = () => !!(CLIENT_ID && CLIENT_SECRET);

// Pictures only ever come from Google's own image hosts.
const IMG_HOSTS = new Set(['yt3.ggpht.com', 'yt3.googleusercontent.com', 'lh3.googleusercontent.com']);
function safeImage(u, size = 176) {
  try {
    const url = new URL(String(u));
    if (url.protocol !== 'https:' || !IMG_HOSTS.has(url.hostname)) return '';
    const base = url.href.replace(/=[swh]\d+[^/]*$/, '');
    return `${base}=s${size}-c-k-c0x00ffffff-no-rj`;
  } catch {
    return '';
  }
}

// ---------- token file ----------
let tokens = null; // { refresh_token, access_token, expires_at }
let profile = null; // { name, avatar }
function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (j && typeof j.refresh_token === 'string') {
      tokens = { refresh_token: j.refresh_token, access_token: j.access_token || '', expires_at: Number(j.expires_at) || 0 };
      profile = j.profile && typeof j.profile === 'object' ? { name: String(j.profile.name || ''), avatar: safeImage(j.profile.avatar) } : null;
    }
  } catch {
    /* not signed in */
  }
}
function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...tokens, profile }), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
    fs.chmodSync(FILE, 0o600);
  } catch (e) {
    console.error('Could not save the sign-in:', e.message);
  }
}
function wipe() {
  tokens = null;
  profile = null;
  try {
    fs.rmSync(FILE, { force: true });
  } catch {
    /* ignore */
  }
}
load();

// ---------- Google calls ----------
async function form(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json: j };
}

async function accessToken() {
  if (!tokens) return '';
  if (tokens.access_token && tokens.expires_at - 60000 > Date.now()) return tokens.access_token;
  const r = await form(`${OAUTH}/token`, {
    client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: tokens.refresh_token, grant_type: 'refresh_token',
  });
  if (!r.ok) {
    if (r.json && r.json.error === 'invalid_grant') {
      wipe(); // revoked, or a "Testing" app's 7-day refresh token ran out
      throw Object.assign(new Error('Your Google sign-in ran out. Sign in again.'), { expired: true });
    }
    throw new Error('Google did not answer. Try again in a moment.');
  }
  tokens.access_token = r.json.access_token;
  tokens.expires_at = Date.now() + (Number(r.json.expires_in) || 3600) * 1000;
  save();
  return tokens.access_token;
}

async function gGet(url) {
  const token = await accessToken();
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = (j.error && (j.error.errors && j.error.errors[0] && j.error.errors[0].reason)) || '';
    const msg = reason === 'quotaExceeded'
      ? "Google's daily limit for this app is used up. Try again tomorrow."
      : 'Google would not share that. Try again in a moment.';
    throw Object.assign(new Error(msg), { status: r.status === 401 ? 401 : 502 });
  }
  return j;
}

async function fetchProfile() {
  let name = '';
  let avatar = '';
  try {
    const u = await gGet(USERINFO);
    name = String(u.name || u.given_name || '');
    avatar = safeImage(u.picture);
  } catch {
    /* fall back to the channel below */
  }
  try {
    const c = await gGet(`${API}/youtube/v3/channels?part=snippet&mine=true`);
    const s = c.items && c.items[0] && c.items[0].snippet;
    if (s) {
      name = name || String(s.title || '');
      avatar = avatar || safeImage(s.thumbnails && ((s.thumbnails.default || {}).url || (s.thumbnails.medium || {}).url));
    }
  } catch {
    /* optional */
  }
  profile = { name: name.slice(0, 80), avatar };
  save();
}

let subsCache = { at: 0, items: null };
async function fetchSubscriptions() {
  if (subsCache.items && Date.now() - subsCache.at < 10 * 60 * 1000) return subsCache.items;
  const items = [];
  let pageToken = '';
  for (let page = 0; page < 3; page++) {
    const q = new URLSearchParams({ part: 'snippet', mine: 'true', maxResults: '50', order: 'relevance' });
    if (pageToken) q.set('pageToken', pageToken);
    const j = await gGet(`${API}/youtube/v3/subscriptions?${q}`);
    for (const it of j.items || []) {
      const s = it.snippet || {};
      const id = s.resourceId && s.resourceId.channelId;
      if (!/^UC[A-Za-z0-9_-]{22}$/.test(id || '')) continue;
      const thumbs = s.thumbnails || {};
      items.push({ id, name: String(s.title || '').slice(0, 100), avatar: safeImage((thumbs.default || thumbs.medium || {}).url) });
    }
    pageToken = j.nextPageToken || '';
    if (!pageToken) break;
  }
  subsCache = { at: Date.now(), items };
  return items;
}

// ---------- routes ----------
function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '::1' || a === '127.0.0.1' || a.startsWith('::ffff:127.');
}
function hostIsLocal(req) {
  const h = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}
// A signed-in Google account is only offered to the device the server runs on, unless the owner opts in.
function allowed(req) {
  if (ALLOW_REMOTE) return true;
  return isLoopback(req) && hostIsLocal(req) && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
}

function register(app, { rateLimit }) {
  const limit = rateLimit({ windowMs: 60000, max: 60 });
  let pending = null; // { deviceCode, expiresAt, interval, lastPoll }

  const guard = (req, res, next) => {
    if (!allowed(req)) {
      return res.status(403).json({ error: 'Google sign-in only works on the device that runs the server.' });
    }
    if (req.method !== 'GET' && req.get('x-pulsewave') !== '1') return res.status(403).json({ error: 'Request not allowed.' });
    if (!configured()) return res.status(501).json({ error: 'Google sign-in is not set up on this server.', code: 'NOT_CONFIGURED' });
    next();
  };

  app.get('/api/account', limit, (req, res) => {
    const ok = allowed(req);
    res.set('Cache-Control', 'no-store');
    res.json({
      configured: configured(),
      allowed: ok,
      signedIn: ok && !!tokens,
      profile: ok && tokens ? profile || { name: '', avatar: '' } : null,
    });
  });

  app.post('/api/account/start', limit, guard, async (_req, res) => {
    try {
      const r = await form(`${OAUTH}/device/code`, { client_id: CLIENT_ID, scope: SCOPE });
      if (!r.ok || !r.json.device_code) {
        const why = r.json && r.json.error;
        const msg = why === 'invalid_client' || why === 'invalid_request'
          ? 'Google did not accept the client ID. Check GOOGLE_CLIENT_ID in your .env file.'
          : 'Google would not start the sign-in. Try again in a moment.';
        return res.status(502).json({ error: msg });
      }
      const j = r.json;
      pending = {
        deviceCode: j.device_code,
        expiresAt: Date.now() + (Number(j.expires_in) || 1800) * 1000,
        interval: Math.max(3, Number(j.interval) || 5),
        lastPoll: 0,
      };
      res.json({
        userCode: String(j.user_code || ''),
        verificationUrl: String(j.verification_url || j.verification_uri || 'https://www.google.com/device'),
        expiresIn: Number(j.expires_in) || 1800,
        interval: pending.interval,
      });
    } catch {
      res.status(502).json({ error: 'Could not reach Google. Check your connection.' });
    }
  });

  app.post('/api/account/poll', limit, guard, async (_req, res) => {
    if (!pending) return res.json({ status: 'none' });
    if (Date.now() > pending.expiresAt) { pending = null; return res.json({ status: 'expired' }); }
    if (Date.now() - pending.lastPoll < (pending.interval - 1) * 1000) return res.json({ status: 'pending' });
    pending.lastPoll = Date.now();
    try {
      const r = await form(`${OAUTH}/token`, {
        client_id: CLIENT_ID, client_secret: CLIENT_SECRET, device_code: pending.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (r.ok && r.json.refresh_token) {
        pending = null;
        tokens = {
          refresh_token: r.json.refresh_token,
          access_token: r.json.access_token || '',
          expires_at: Date.now() + (Number(r.json.expires_in) || 3600) * 1000,
        };
        subsCache = { at: 0, items: null };
        save();
        await fetchProfile();
        return res.json({ status: 'done', profile });
      }
      const err = (r.json && r.json.error) || '';
      if (err === 'authorization_pending') return res.json({ status: 'pending' });
      if (err === 'slow_down') { pending.interval += 5; return res.json({ status: 'pending' }); }
      if (err === 'access_denied') { pending = null; return res.json({ status: 'denied' }); }
      if (err === 'expired_token') { pending = null; return res.json({ status: 'expired' }); }
      pending = null;
      return res.status(502).json({ error: 'Google stopped the sign-in. Start again.' });
    } catch {
      return res.status(502).json({ error: 'Could not reach Google. Check your connection.' });
    }
  });

  app.post('/api/account/logout', limit, guard, async (_req, res) => {
    const t = tokens;
    pending = null;
    subsCache = { at: 0, items: null };
    wipe();
    if (t) {
      try {
        await form(`${OAUTH}/revoke`, { token: t.refresh_token }); // best effort
      } catch {
        /* the token is already deleted here */
      }
    }
    res.json({ ok: true });
  });

  app.get('/api/account/subscriptions', limit, guard, async (_req, res) => {
    if (!tokens) return res.status(401).json({ error: 'Sign in to see your subscriptions.' });
    try {
      res.set('Cache-Control', 'no-store');
      res.json({ items: await fetchSubscriptions() });
    } catch (e) {
      res.status(e.expired || e.status === 401 ? 401 : 502).json({ error: e.message });
    }
  });
}

module.exports = { register, safeImage, IMG_HOSTS };
