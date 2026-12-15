'use strict';

/**
 * Pulsewave Friends: accounts, stories, story likes and one-to-one messages.
 *
 * It only connects people who use the SAME Pulsewave server, so it is meant for a server that
 * all your friends can reach (see README, "Host it for your friends"). Everything is stored in
 * DATA_DIR (social.json and a stories/ folder), small-scale by design: tens of people, not thousands.
 *
 * Plain talk about privacy: messages are not end-to-end encrypted. Whoever runs the server can read
 * them. People sign in with a Pulsewave username and password (kept as a salted scrypt hash),
 * separate from any Google account.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const FILE = path.join(DATA_DIR, 'social.json');
const MEDIA_DIR = path.join(DATA_DIR, 'stories');
const ENABLED = process.env.SOCIAL_DISABLED !== '1';
const INVITE = process.env.SOCIAL_INVITE_CODE || '';
const MAX_USERS = Math.max(1, parseInt(process.env.SOCIAL_MAX_USERS, 10) || 500);
const STORY_TTL = Math.max(0.01, parseFloat(process.env.SOCIAL_STORY_TTL_MIN) || 24 * 60) * 60 * 1000;
const SESSION_TTL = 60 * 24 * 60 * 60 * 1000;
const COOKIE = 'pw_sess';
const MAX_PHOTO = 3 * 1024 * 1024;
const MAX_ACTIVE_STORIES = 30;
const MAX_FOLLOWING = 500;
const KEEP_MESSAGES = 500;
const BG_COUNT = 6;

const USER_RE = /^[a-z0-9_]{3,20}$/;
const VIDEO_RE = /^[\w-]{11}$/;

// ---------- storage ----------
let db = { users: {}, sessions: {}, follows: {}, blocks: {}, stories: {}, chats: {}, seq: 1 };
let saveTimer = null;

function load() {
  try {
    db = Object.assign(db, JSON.parse(fs.readFileSync(FILE, 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      try { fs.renameSync(FILE, `${FILE}.bad-${Date.now()}`); } catch { /* nothing to keep */ }
    }
  }
}
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('Could not save social data:', e.message);
  }
}
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveNow, 300);
  saveTimer.unref();
}

// ---------- small helpers ----------
const now = () => Date.now();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const fail = (res, status, error, code) => res.status(status).json({ error, code: code || undefined });
const cleanName = (s, max = 40) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
// a YouTube video reference kept on a story (a song for the story music, or a shared video/Short)
const cleanRef = (o, titleKey, extraKey) => {
  if (!o || typeof o !== 'object' || !VIDEO_RE.test(String(o.id || ''))) return null;
  const ref = { id: String(o.id), title: cleanName(o[titleKey], 120) || 'YouTube video' };
  const extra = extraKey ? cleanName(o[extraKey], 80) : '';
  if (extra) ref[extraKey] = extra;
  return ref;
};
const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const list = (o, k) => (o[k] = o[k] || []);
const has = (o, k, v) => (o[k] || []).includes(v);
function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}
const scrypt = (pw, salt) => new Promise((resolve, reject) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? reject(e) : resolve(k))));
const blockedEither = (a, b) => has(db.blocks, a, b) || has(db.blocks, b, a);
const pairKey = (a, b) => [a, b].sort().join('|');
const connected = (a, b) => has(db.follows, a, b) || has(db.follows, b, a);

function publicUser(id) {
  const u = db.users[id];
  return u ? { user: u.id, display: u.display } : null;
}
function activeStories(userId) {
  const t = now();
  return Object.values(db.stories).filter((s) => s.user === userId && s.exp > t).sort((a, b) => a.at - b.at);
}
function canView(me, story) {
  if (!story || story.exp <= now()) return false;
  if (story.user === me) return true;
  return has(db.follows, me, story.user) && !blockedEither(me, story.user);
}
function dropStory(s) {
  delete db.stories[s.id];
  if (s.file) fs.unlink(path.join(MEDIA_DIR, s.file), () => {});
}
function sweepStories() {
  const t = now();
  let changed = false;
  for (const s of Object.values(db.stories)) {
    if (s.exp <= t) { dropStory(s); changed = true; }
  }
  if (changed) save();
}

// ---------- routes ----------
function register(app, { rateLimit }) {
  const base = '/api/social';
  const router = express.Router();

  if (!ENABLED) {
    app.get(`${base}/config`, (req, res) => res.json({ enabled: false }));
    return;
  }

  load();
  try { fs.mkdirSync(MEDIA_DIR, { recursive: true, mode: 0o700 }); } catch { /* reported on first upload */ }
  sweepStories();
  setInterval(sweepStories, 10 * 60 * 1000).unref();
  process.on('exit', () => { if (saveTimer) saveNow(); }); // runs on a normal stop too (server.js calls process.exit)

  // Writes need the custom header, so another website cannot act for a signed-in person
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('X-Pulsewave') !== '1') return fail(res, 403, 'Request refused.');
    res.set('Cache-Control', 'no-store');
    next();
  });

  const authLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 40 });
  const signupLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 15 });
  const writeLimit = rateLimit({ windowMs: 60 * 1000, max: 120 });
  const uploadLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 60 });
  const fails = new Map(); // username -> {n, until}

  function startSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.sessions[sha(token)] = { user: userId, exp: now() + SESSION_TTL };
    const mine = Object.entries(db.sessions).filter(([, v]) => v.user === userId).sort((a, b) => a[1].exp - b[1].exp);
    while (mine.length > 8) delete db.sessions[mine.shift()[0]];
    const secure = req.secure ? '; Secure' : '';
    res.set('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}${secure}`);
    save();
  }
  function endSession(req, res) {
    const token = readCookie(req, COOKIE);
    if (token) delete db.sessions[sha(token)];
    res.set('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    save();
  }
  function whoIs(req) {
    const token = readCookie(req, COOKIE);
    if (!token) return null;
    const s = db.sessions[sha(token)];
    if (!s) return null;
    if (s.exp <= now()) { delete db.sessions[sha(token)]; return null; }
    return db.users[s.user] || null;
  }
  const auth = (req, res, next) => {
    const me = whoIs(req);
    if (!me) return fail(res, 401, 'Sign in to use stories and messages.', 'SIGNED_OUT');
    req.me = me;
    next();
  };
  const target = (req, res, next) => {
    const id = String(req.params.user || '').toLowerCase();
    const u = db.users[id];
    if (!u || id === req.me.id) return fail(res, 404, 'That person was not found.');
    req.other = u;
    next();
  };
  const meJson = (u) => ({ user: u.id, display: u.display });

  // ----- accounts -----
  router.get('/config', (req, res) => {
    const me = whoIs(req);
    res.json({ enabled: true, inviteRequired: !!INVITE, me: me ? meJson(me) : null });
  });

  router.post('/signup', signupLimit, async (req, res) => {
    try {
      const b = req.body || {};
      const username = String(b.username || '').trim().toLowerCase();
      const password = String(b.password || '');
      if (!USER_RE.test(username)) return fail(res, 400, 'Pick a username with 3 to 20 letters, numbers or underscores.', 'USERNAME');
      if (password.length < 8 || password.length > 200) return fail(res, 400, 'Use a password with at least 8 characters.', 'PASSWORD');
      if (INVITE && !same(String(b.invite || '').trim(), INVITE)) return fail(res, 403, 'That invite code is not right.', 'INVITE');
      if (db.users[username]) return fail(res, 409, 'That username is taken. Try another one.', 'TAKEN');
      if (Object.keys(db.users).length >= MAX_USERS) return fail(res, 403, 'This server is full.', 'FULL');
      const salt = crypto.randomBytes(16);
      const hash = await scrypt(password, salt);
      if (db.users[username]) return fail(res, 409, 'That username is taken. Try another one.', 'TAKEN');
      db.users[username] = { id: username, display: cleanName(b.display) || username, salt: salt.toString('hex'), hash: hash.toString('hex'), created: now() };
      startSession(req, res, username);
      res.json({ me: meJson(db.users[username]) });
    } catch {
      fail(res, 500, 'Could not create the account. Try again.');
    }
  });

  router.post('/login', authLimit, async (req, res) => {
    try {
      const b = req.body || {};
      const username = String(b.username || '').trim().toLowerCase();
      const password = String(b.password || '').slice(0, 200);
      const f = fails.get(username);
      if (f && f.until > now()) return fail(res, 429, 'Too many wrong passwords. Try again in a few minutes.', 'LOCKED');
      const u = db.users[username];
      const salt = u ? Buffer.from(u.salt, 'hex') : Buffer.alloc(16);
      const hash = await scrypt(password, salt);
      if (!u || !crypto.timingSafeEqual(hash, Buffer.from(u.hash, 'hex'))) {
        const rec = f && f.until <= now() && f.n < 8 ? f : { n: 0, until: 0 };
        rec.n += 1;
        if (rec.n >= 8) { rec.until = now() + 15 * 60 * 1000; rec.n = 0; }
        fails.set(username, rec);
        return fail(res, 401, 'Wrong username or password.', 'LOGIN');
      }
      fails.delete(username);
      startSession(req, res, u.id);
      res.json({ me: meJson(u) });
    } catch {
      fail(res, 500, 'Could not sign in. Try again.');
    }
  });

  router.post('/logout', (req, res) => {
    endSession(req, res);
    res.json({ ok: true });
  });

  router.post('/profile', auth, writeLimit, (req, res) => {
    const display = cleanName((req.body || {}).display);
    if (!display) return fail(res, 400, 'Enter a name.');
    req.me.display = display;
    save();
    res.json({ me: meJson(req.me) });
  });

  router.post('/delete', auth, authLimit, async (req, res) => {
    try {
      const u = req.me;
      const hash = await scrypt(String((req.body || {}).password || '').slice(0, 200), Buffer.from(u.salt, 'hex'));
      if (!crypto.timingSafeEqual(hash, Buffer.from(u.hash, 'hex'))) return fail(res, 401, 'Wrong password.', 'LOGIN');
      for (const s of Object.values(db.stories)) if (s.user === u.id) dropStory(s);
      for (const s of Object.values(db.stories)) {
        s.likes = (s.likes || []).filter((x) => x !== u.id);
        s.views = (s.views || []).filter((x) => x !== u.id);
      }
      for (const [k, v] of Object.entries(db.sessions)) if (v.user === u.id) delete db.sessions[k];
      for (const k of Object.keys(db.chats)) if (k.split('|').includes(u.id)) delete db.chats[k];
      delete db.follows[u.id];
      delete db.blocks[u.id];
      for (const k of Object.keys(db.follows)) db.follows[k] = db.follows[k].filter((x) => x !== u.id);
      for (const k of Object.keys(db.blocks)) db.blocks[k] = db.blocks[k].filter((x) => x !== u.id);
      delete db.users[u.id];
      res.set('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
      save();
      res.json({ ok: true });
    } catch {
      fail(res, 500, 'Could not delete the account. Try again.');
    }
  });

  // ----- people -----
  const relation = (me, id) => ({
    ...publicUser(id),
    following: has(db.follows, me, id),
    followsYou: has(db.follows, id, me),
    blocked: has(db.blocks, me, id),
  });

  router.get('/users', auth, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 30);
    if (!q) return res.json({ items: [] });
    const items = Object.values(db.users)
      .filter((u) => u.id !== req.me.id && !has(db.blocks, u.id, req.me.id) && (u.id.includes(q) || u.display.toLowerCase().includes(q)))
      .sort((a, b) => Number(b.id.startsWith(q)) - Number(a.id.startsWith(q)) || a.id.localeCompare(b.id))
      .slice(0, 20)
      .map((u) => relation(req.me.id, u.id));
    res.json({ items });
  });

  router.get('/people', auth, (req, res) => {
    const me = req.me.id;
    const following = (db.follows[me] || []).filter((id) => db.users[id]).map((id) => relation(me, id));
    const followers = Object.keys(db.follows).filter((id) => has(db.follows, id, me) && db.users[id] && !blockedEither(me, id)).map((id) => relation(me, id));
    const blocked = (db.blocks[me] || []).filter((id) => db.users[id]).map((id) => relation(me, id));
    res.json({ following, followers, blocked });
  });

  router.post('/follow/:user', auth, writeLimit, target, (req, res) => {
    const me = req.me.id;
    const id = req.other.id;
    if (blockedEither(me, id)) return fail(res, 403, 'You cannot follow this person.');
    const mine = list(db.follows, me);
    if (!mine.includes(id)) {
      if (mine.length >= MAX_FOLLOWING) return fail(res, 400, 'You follow the most people allowed.');
      mine.push(id);
      save();
    }
    res.json(relation(me, id));
  });

  router.post('/unfollow/:user', auth, writeLimit, target, (req, res) => {
    const me = req.me.id;
    db.follows[me] = (db.follows[me] || []).filter((x) => x !== req.other.id);
    save();
    res.json(relation(me, req.other.id));
  });

  router.post('/block/:user', auth, writeLimit, target, (req, res) => {
    const me = req.me.id;
    const id = req.other.id;
    if (!has(db.blocks, me, id)) list(db.blocks, me).push(id);
    db.follows[me] = (db.follows[me] || []).filter((x) => x !== id);
    db.follows[id] = (db.follows[id] || []).filter((x) => x !== me);
    save();
    res.json(relation(me, id));
  });

  router.post('/unblock/:user', auth, writeLimit, target, (req, res) => {
    const me = req.me.id;
    db.blocks[me] = (db.blocks[me] || []).filter((x) => x !== req.other.id);
    save();
    res.json(relation(me, req.other.id));
  });

  // ----- stories -----
  function storyJson(s, me) {
    const mine = s.user === me;
    const o = {
      id: s.id, type: s.type, at: s.at, exp: s.exp,
      text: s.text || '', bg: s.bg || 0, caption: s.caption || '',
      liked: (s.likes || []).includes(me), seen: (s.views || []).includes(me),
    };
    if (s.type === 'photo') o.src = `${base}/media/${s.id}`;
    if (s.type === 'video' && s.video) o.video = s.video;
    if (s.music) o.music = s.music;
    if (mine) { o.likes = (s.likes || []).length; o.views = (s.views || []).length; }
    return o;
  }

  router.get('/stories', auth, (req, res) => {
    const me = req.me.id;
    const who = [me, ...(db.follows[me] || []).filter((id) => db.users[id] && !blockedEither(me, id))];
    const groups = [];
    for (const id of who) {
      const items = activeStories(id);
      if (!items.length) continue;
      const stories = items.map((s) => storyJson(s, me));
      groups.push({
        ...publicUser(id), mine: id === me, stories,
        allSeen: id === me ? true : stories.every((s) => s.seen),
        latest: items[items.length - 1].at,
      });
    }
    groups.sort((a, b) => Number(b.mine) - Number(a.mine) || Number(a.allSeen) - Number(b.allSeen) || b.latest - a.latest);
    res.json({ items: groups });
  });

  const rawJpeg = express.raw({ type: 'image/jpeg', limit: MAX_PHOTO });
  router.post('/stories', auth, uploadLimit, rawJpeg, (req, res) => {
    const me = req.me.id;
    if (activeStories(me).length >= MAX_ACTIVE_STORIES) return fail(res, 400, 'You already have the most stories allowed. Delete one first.');
    const id = crypto.randomBytes(9).toString('base64url');
    const story = { id, user: me, at: now(), exp: now() + STORY_TTL, likes: [], views: [] };
    const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
    if (body.type === 'video') {
      // a funny video or Short shared to the story; it plays in Pulsewave, never a copy of the file
      const video = cleanRef(body.video, 'title', 'channel');
      if (!video) return fail(res, 400, 'That video cannot be shared.');
      story.type = 'video';
      story.video = video;
      story.caption = cleanName(body.caption, 120);
      db.stories[id] = story;
      save();
      return res.json(storyJson(story, me));
    }
    // a song for the story: shown with a link to the song on YouTube
    const music = cleanRef(
      Buffer.isBuffer(req.body) ? { id: req.query.music, title: req.query.musicTitle, artist: req.query.musicArtist } : body.music,
      'title', 'artist');
    if (music) story.music = music;
    if (Buffer.isBuffer(req.body) && req.body.length) {
      const b = req.body;
      if (b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return fail(res, 400, 'Choose a JPEG photo.');
      story.type = 'photo';
      story.file = `${id}.jpg`;
      story.caption = cleanName(req.query.caption, 120);
      try {
        fs.mkdirSync(MEDIA_DIR, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(MEDIA_DIR, story.file), b, { mode: 0o600 });
      } catch {
        return fail(res, 500, 'Could not save the photo on the server.');
      }
    } else {
      const text = cleanName(body.text, 200);
      const bg = Number.isInteger(body.bg) ? body.bg : 0;
      if (!text) return fail(res, 400, 'Write something or choose a photo.');
      story.type = 'text';
      story.text = text;
      story.bg = Math.min(Math.max(bg, 0), BG_COUNT - 1);
    }
    db.stories[id] = story;
    save();
    res.json(storyJson(story, me));
  });

  const story = (req, res, next) => {
    const s = db.stories[String(req.params.id)];
    if (!s || !canView(req.me.id, s)) return fail(res, 404, 'That story is gone.', 'GONE');
    req.story = s;
    next();
  };

  router.get('/media/:id', auth, story, (req, res) => {
    if (req.story.type !== 'photo') return fail(res, 404, 'Not found.');
    res.set({
      'Content-Type': 'image/jpeg',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cache-Control': 'private, max-age=3600',
    });
    fs.createReadStream(path.join(MEDIA_DIR, req.story.file)).on('error', () => res.destroy()).pipe(res);
  });

  router.post('/stories/:id/seen', auth, writeLimit, story, (req, res) => {
    const s = req.story;
    if (s.user !== req.me.id && !s.views.includes(req.me.id)) { s.views.push(req.me.id); save(); }
    res.json({ ok: true });
  });

  router.post('/stories/:id/like', auth, writeLimit, story, (req, res) => {
    const s = req.story;
    if (s.user === req.me.id) return fail(res, 400, 'You cannot like your own story.');
    if (!s.likes.includes(req.me.id)) { s.likes.push(req.me.id); save(); }
    res.json({ liked: true });
  });

  router.post('/stories/:id/unlike', auth, writeLimit, story, (req, res) => {
    const s = req.story;
    s.likes = s.likes.filter((x) => x !== req.me.id);
    save();
    res.json({ liked: false });
  });

  router.get('/stories/:id/viewers', auth, story, (req, res) => {
    const s = req.story;
    if (s.user !== req.me.id) return fail(res, 403, 'Only the person who posted can see this.');
    const items = s.views.filter((id) => db.users[id]).slice(-100).reverse().map((id) => ({ ...publicUser(id), liked: s.likes.includes(id) }));
    res.json({ items, likes: s.likes.length, views: s.views.length });
  });

  router.post('/stories/:id/delete', auth, writeLimit, (req, res) => {
    const s = db.stories[String(req.params.id)];
    if (!s || s.user !== req.me.id) return fail(res, 404, 'That story is gone.', 'GONE');
    dropStory(s);
    save();
    res.json({ ok: true });
  });

  // ----- messages -----
  const messageJson = (m) => ({ id: m.id, from: m.from, at: m.at, text: m.text || '', video: m.video || null });
  const chatOf = (a, b, create) => {
    const k = pairKey(a, b);
    if (!db.chats[k] && create) db.chats[k] = { msgs: [], read: {} };
    return db.chats[k];
  };
  const unreadIn = (chat, me) => {
    const seen = (chat.read || {})[me] || 0;
    return chat.msgs.filter((m) => m.from !== me && m.id > seen).length;
  };

  router.get('/chats', auth, (req, res) => {
    const me = req.me.id;
    const items = [];
    for (const [k, chat] of Object.entries(db.chats)) {
      const ids = k.split('|');
      if (!ids.includes(me) || !chat.msgs.length) continue;
      const other = ids[0] === me ? ids[1] : ids[0];
      if (!db.users[other] || blockedEither(me, other)) continue;
      const last = chat.msgs[chat.msgs.length - 1];
      items.push({ ...publicUser(other), last: messageJson(last), unread: unreadIn(chat, me), at: last.at });
    }
    items.sort((a, b) => b.at - a.at);
    res.json({ items });
  });

  router.get('/unread', auth, (req, res) => {
    const me = req.me.id;
    let n = 0;
    for (const [k, chat] of Object.entries(db.chats)) {
      const ids = k.split('|');
      if (!ids.includes(me)) continue;
      const other = ids[0] === me ? ids[1] : ids[0];
      if (blockedEither(me, other)) continue;
      n += unreadIn(chat, me);
    }
    // stories from people you follow that you have not watched yet
    let stories = 0;
    for (const id of (db.follows[me] || [])) {
      if (!db.users[id] || blockedEither(me, id)) continue;
      if (activeStories(id).some((s) => !s.views.includes(me))) stories += 1;
    }
    res.json({ messages: n, stories });
  });

  router.get('/chats/:user', auth, target, (req, res) => {
    const me = req.me.id;
    const other = req.other.id;
    const chat = chatOf(me, other, false);
    const after = parseInt(req.query.after, 10) || 0;
    let msgs = chat ? chat.msgs.filter((m) => m.id > after) : [];
    if (!after) msgs = msgs.slice(-100);
    if (chat && chat.msgs.length) {
      const lastId = chat.msgs[chat.msgs.length - 1].id;
      if ((chat.read[me] || 0) < lastId) { chat.read[me] = lastId; save(); }
    }
    const blocked = blockedEither(me, other);
    res.json({
      with: relation(me, other),
      canSend: !blocked && connected(me, other),
      messages: blocked ? [] : msgs.map(messageJson),
    });
  });

  const sendLimit = rateLimit({ windowMs: 60 * 1000, max: 60 });
  router.post('/chats/:user', auth, sendLimit, target, (req, res) => {
    const me = req.me.id;
    const other = req.other.id;
    if (blockedEither(me, other)) return fail(res, 403, 'You cannot message this person.');
    if (!connected(me, other)) return fail(res, 403, 'Follow this person to message them.', 'FOLLOW');
    const b = req.body || {};
    const text = String(b.text == null ? '' : b.text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 1000);
    let video = null;
    if (b.video && typeof b.video === 'object' && VIDEO_RE.test(String(b.video.id || ''))) {
      video = { id: String(b.video.id), title: cleanName(b.video.title, 120) };
    }
    if (!text && !video) return fail(res, 400, 'Write a message first.');
    const chat = chatOf(me, other, true);
    const m = { id: db.seq++, from: me, at: now(), text };
    if (video) m.video = video;
    chat.msgs.push(m);
    if (chat.msgs.length > KEEP_MESSAGES) chat.msgs.splice(0, chat.msgs.length - KEEP_MESSAGES);
    chat.read[me] = m.id;
    save();
    res.json(messageJson(m));
  });

  app.use(base, router);
}

module.exports = { register };
