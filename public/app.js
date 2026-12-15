(() => {
  'use strict';

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const compactNum = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
  const fmtViews = (n) => (n ? `${compactNum.format(n)} views` : '');
  const fmtSubs = (n) => (n ? `${compactNum.format(n)} subscribers` : '');
  const fmtSize = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(1)} MB`);
  const qLabel = (type, q) => (type === 'mp3' ? `${q} kbps` : `${q}p`);
  const isActive = (d) => d.status === 'queued' || d.status === 'downloading' || d.status === 'processing';
  const typeIcon = (type) => (type === 'mp3' ? 'music' : 'film');
  const firstChar = (s) => ([...String(s || '').trim()][0] || '?').toUpperCase();
  const ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const CH_RE = /^UC[A-Za-z0-9_-]{22}$/;
  const thumbOf = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
  const IMG_OK = /^https:\/\/(yt3\.ggpht\.com|yt3\.googleusercontent\.com|lh3\.googleusercontent\.com)\//;
  const hueOf = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) % 360; return h; };
  const shortUrl = (id) => `https://www.youtube.com/shorts/${id}`;

  function fmtAgo(iso) {
    const t = Date.parse(iso || '');
    if (!t) return '';
    const days = Math.max(0, Math.round((Date.now() - t) / 864e5));
    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    if (days < 30) return rtf.format(-days, 'day');
    if (days < 365) return rtf.format(-Math.round(days / 30), 'month');
    return rtf.format(-Math.round(days / 365), 'year');
  }

  const CATS = [
    ['all', 'All'], ['music', 'Music'], ['gaming', 'Gaming'], ['news', 'News'], ['podcasts', 'Podcasts'],
    ['sports', 'Sports'], ['comedy', 'Comedy'], ['tech', 'Tech'], ['cooking', 'Cooking'], ['movies', 'Movies'],
  ];
  const QUALITY = {
    mp3: [['128', 'Small file'], ['192', 'Balanced'], ['320', 'Best quality']],
    mp4: [['360', 'Smallest'], ['480', 'Standard'], ['720', 'HD'], ['1080', 'Full HD']],
  };
  const HINT = {
    mp3: 'Audio only, with cover art and song tags.',
    mp4: 'Video and sound together, in a format every phone and TV plays.',
  };
  const YT_ORIGIN = 'https://www.youtube-nocookie.com';
  // Inside the Android app, Google sign-in is done by the app itself (Google Play services), with no keys to set up
  const NATIVE_GOOGLE = !!(window.Android && typeof window.Android.googleSignIn === 'function');

  /* ---------- state ---------- */
  const state = {
    view: 'home',
    channelFrom: 'home',
    cat: 'all',
    downloads: store.get('pw.downloads', []),
    prefs: Object.assign({ mp3: '192', mp4: '720' }, store.get('pw.prefs', {})),
    recent: store.get('pw.recent', []),
    history: store.get('pw.history', []),
    likes: store.get('pw.likes', {}),
    social: false, // a Friends screen (messages, people, new story) is open
    subs: store.get('pw.subs', []),
    autoplay: store.get('pw.autoplay', true) !== false,
    search: { open: false, mode: 'typing', q: '', items: [], n: 0, ctl: null },
    under: 'home', // the tab beneath Shorts
    account: { configured: NATIVE_GOOGLE, allowed: true, signedIn: false, profile: null }, // from the server (or the Android app)
    gsubs: (store.get('pw.gsubs', []) || []).filter((c) => c && /^UC[\w-]{22}$/.test(c.id)).slice(0, 100), // subscriptions read from the signed-in Google account (kept on this phone so the first screen already knows them)
    catTouched: false,
    local: store.get('pw.profile', null), // a name stored on this phone
    signin: { stage: 'idle', token: 0, timer: 0, code: '', url: '', interval: 5 },
    watchOpen: false,
    mini: false,
    playing: false,
    sheet: null,
    ttlMin: 30,
  };
  const streams = new Map();
  const feeds = {};
  const registry = new Map(); // id -> item, so a tapped row can find its data
  let W = null; // the video on the watch page: { item, info, next, token }
  let player = null; // { frame, gotMsg }
  let watchToken = 0;

  const els = {
    app: $('#app'), nav: $('#nav'), badge: $('#badge'),
    cats: $('#cats'), feed: $('#feed'),
    subsStrip: $('#subsStrip'), subsFeed: $('#subsFeed'), subsEmpty: $('#subsEmpty'),
    hisHead: $('#hisHead'), hisList: $('#hisList'), hisEmpty: $('#hisEmpty'),
    dlList: $('#dlList'), dlListWrap: $('#dlListWrap'), dlEmpty: $('#dlEmpty'), dlHead: $('#dlHead'),
    chHead: $('#chHead'), chList: $('#chList'),
    watch: $('#watch'), wBody: $('#wBody'), wFrame: $('#wFrame'), wErr: $('#wErr'), wErrText: $('#wErrText'),
    wErrYt: $('#wErrYt'), wExpand: $('#wExpand'), mTitle: $('#mTitle'), mMeta: $('#mMeta'), mToggle: $('#mToggle'),
    wTitle: $('#wTitle'), wMeta: $('#wMeta'), wAv: $('#wAv'), wChName: $('#wChName'), wChSub: $('#wChSub'),
    wSub: $('#wSub'), wDl: $('#wDl'), wYt: $('#wYt'), wDescWrap: $('#wDescWrap'), wDesc: $('#wDesc'), wMore: $('#wMore'),
    autoplay: $('#autoplay'), wNext: $('#wNext'),
    spage: $('#spage'), q: $('#q'), field: $('#field'), sSuggest: $('#sSuggest'), sResults: $('#sResults'), sBody: $('#sBody'),
    scrim: $('#scrim'), sheet: $('#sheet'), grab: $('#grab'),
    toasts: $('#toasts'), banners: $('#banners'), installRow: $('#installRow'), serverRow: $('#serverRow'),
    bg: $('.bg'), meBtn: $('#meBtn'), youCard: $('#youCard'), signin: $('#signin'), hisCount: $('#hisCount'),
    forYou: $('#forYou'), chStrip: $('#chStrip'), shorts: $('#shorts'), shPager: $('#shPager'),
    autoplay2: $('#autoplay2'), glassSwitch: $('#glassSwitch'), wLike: $('#wLike'), wSend: $('#wSend'),
  };

  const persistDownloads = () => store.set('pw.downloads', state.downloads.slice(0, 50));

  /* ---------- small building blocks ---------- */
  const slim = (it) => ({
    id: it.id,
    title: it.title || 'Untitled',
    channel: it.channel || '',
    channelId: CH_RE.test(it.channelId || '') ? it.channelId : '',
    duration: Number(it.duration) || 0,
    durationText: it.durationText || '',
    views: Number(it.views) || 0,
  });
  function register(items) {
    items.forEach((it) => registry.set(it.id, slim(it)));
    while (registry.size > 600) registry.delete(registry.keys().next().value);
  }
  function itemById(id) {
    if (registry.has(id)) return registry.get(id);
    const h = state.history.find((x) => x.id === id);
    if (h) return h;
    const d = state.downloads.find((x) => x.vid === id);
    return d ? slim({ id, title: d.title, channel: d.channel }) : null;
  }

  async function api(path, opts = {}) {
    const init = { signal: opts.signal, method: opts.method || 'GET' };
    if (init.method !== 'GET') { init.headers = { 'Content-Type': 'application/json', 'X-Pulsewave': '1' }; init.body = JSON.stringify(opts.body || {}); }
    const r = await fetch(path, init);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: r.status, code: data.code });
    return data;
  }
  const errInfo = (e, title) => (e instanceof TypeError
    ? { title: "Can't reach the server", text: 'Check your connection and that the Pulsewave server is running.' }
    : { title, text: e.message });

  function viHTML(it, compact) {
    const meta = [it.channel, fmtViews(it.views)].filter(Boolean).join(' · ');
    const thumb = `<span class="thumb"><img src="${esc(thumbOf(it.id))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"><span class="dur">${esc(it.durationText || '')}</span></span>`;
    const dl = `<button class="ibtn flat vi-dl" type="button" data-dl="${it.id}" aria-label="Download ${esc(it.title)}">${icon('download')}</button>`;
    const label = `Watch ${esc(it.title)}`;
    if (compact) {
      return `<article class="vi">
        <button class="vi-open" type="button" data-open="${it.id}" aria-label="${label}">${thumb}
          <span class="info"><span class="title">${esc(it.title)}</span>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</span>
        </button>${dl}
      </article>`;
    }
    // full-width card, like YouTube: picture, then channel logo + title + download
    const logo = it.channel
      ? (it.channelId
        ? `<button class="av-btn" type="button" data-ch="${it.channelId}" data-name="${esc(it.channel)}" aria-label="Open channel ${esc(it.channel)}">${avHTML(it.channelId, it.channel)}</button>`
        : avHTML('', it.channel))
      : '';
    return `<article class="vi card">
      <button class="vi-open" type="button" data-open="${it.id}" aria-label="${label}">${thumb}</button>
      <div class="vi-row${logo ? '' : ' noav'}">${logo}
        <div class="info" data-open="${it.id}"><span class="title">${esc(it.title)}</span>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</div>
        ${dl.replace(' vi-dl', '')}
      </div>
    </article>`;
  }
  function listHTML(items, { compact = false, still = false } = {}) {
    register(items);
    return `<div class="list${compact ? ' compact' : ''}${still ? ' still' : ''}">${items.map((it) => viHTML(it, compact)).join('')}</div>`;
  }
  const setHTML = (el, html) => { el.innerHTML = html; watchAvatars(el); };
  function skelHTML(n = 3, compact = false) {
    const row = '<div class="vi skel"><div class="vi-open"><span class="thumb"></span><span class="info"><span class="sk-line"></span><span class="sk-line short"></span></span></div></div>';
    return `<div class="list${compact ? ' compact' : ''}" aria-busy="true">${row.repeat(n)}</div>`;
  }
  function stateHTML(ic, title, text, retryAttr, retryLabel = 'Try again') {
    return `<div class="state">${icon(ic)}<h2>${esc(title)}</h2><p>${esc(text)}</p>${retryAttr ? `<button class="btn primary" type="button" ${retryAttr}>${retryLabel}</button>` : ''}</div>`;
  }

  /* ---------- toast ---------- */
  function toast(msg, type = 'info', action) {
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.setAttribute('role', type === 'bad' ? 'alert' : 'status');
    const lead = type === 'ok' ? 'check' : type === 'bad' ? 'alert' : '';
    t.innerHTML = `${lead ? icon(lead, 'sm') : ''}<span></span>`;
    $('span', t).textContent = msg;
    const dismiss = () => { t.classList.add('out'); setTimeout(() => t.remove(), 170); };
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = action.label;
      b.addEventListener('click', () => { action.fn(); dismiss(); });
      t.appendChild(b);
    }
    els.toasts.appendChild(t);
    while (els.toasts.children.length > 3) els.toasts.firstChild.remove();
    setTimeout(dismiss, action ? 5200 : 3600);
  }

  /* ---------- channel logos ---------- */
  // id -> { a: picture url ('' = none found), n: name, t: when }. Kept on this phone, looked up a couple at a time.
  const AV = { cache: store.get('pw.avatars', {}), queue: [], active: 0, busy: new Set(), failed: new Set(), rowBudget: 24, saveT: 0 };
  const AV_TTL = 30 * 864e5;
  const avatarUrl = (id) => { const c = AV.cache[id]; return c && c.a && IMG_OK.test(c.a) ? c.a : ''; };
  function avHTML(id, name, cls = '') {
    const url = id ? avatarUrl(id) : '';
    return `<span class="av ${cls}" style="--h:${hueOf(id || name || '?')}"${id ? ` data-av="${id}"` : ''}>${esc(firstChar(name))}${url ? `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer" decoding="async">` : ''}</span>`;
  }
  function paintAvatar(id) {
    const url = avatarUrl(id);
    if (!url) return;
    $$(`.av[data-av="${id}"]`).forEach((el) => {
      if ($('img', el)) return;
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      el.appendChild(img);
    });
  }
  function saveAvatars() {
    const keys = Object.keys(AV.cache);
    if (keys.length > 200) keys.sort((a, b) => AV.cache[a].t - AV.cache[b].t).slice(0, keys.length - 200).forEach((k) => delete AV.cache[k]);
    store.set('pw.avatars', AV.cache);
  }
  function putAvatar(id, url, name) {
    if (!CH_RE.test(id || '')) return;
    AV.cache[id] = { a: IMG_OK.test(url || '') ? url : '', n: name || (AV.cache[id] && AV.cache[id].n) || '', t: Date.now() };
    clearTimeout(AV.saveT);
    AV.saveT = setTimeout(saveAvatars, 800);
    paintAvatar(id);
  }
  function wantAvatar(id, prio = false) {
    if (!CH_RE.test(id || '')) return;
    const c = AV.cache[id];
    if (c && Date.now() - c.t < (c.a ? AV_TTL : 864e5)) return;
    if (AV.failed.has(id) || AV.busy.has(id) || AV.queue.includes(id)) return;
    if (prio) AV.queue.unshift(id);
    else if (AV.rowBudget-- > 0) AV.queue.push(id);
    else return;
    pumpAvatars();
  }
  function pumpAvatars() {
    while (AV.active < 2 && AV.queue.length) {
      const id = AV.queue.shift();
      AV.active++;
      AV.busy.add(id);
      api(`/api/avatar/${id}`)
        .then((d) => putAvatar(id, d.avatar, d.name))
        .catch(() => AV.failed.add(id))
        .finally(() => { AV.active--; AV.busy.delete(id); pumpAvatars(); });
    }
  }
  // rows ask for a logo only when they scroll into view
  const avWatcher = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        avWatcher.unobserve(e.target);
        wantAvatar(e.target.dataset.av);
      });
    }, { rootMargin: '200px' })
    : null;
  function watchAvatars(root) {
    $$('.av[data-av]', root).forEach((el) => {
      if ($('img', el)) return;
      if (avWatcher) avWatcher.observe(el); else wantAvatar(el.dataset.av);
    });
  }
  function seedAvatars(list) {
    list.forEach((c) => { if (CH_RE.test(c.id) && c.avatar && IMG_OK.test(c.avatar)) putAvatar(c.id, c.avatar, c.name); });
  }

  /* ---------- "you": Google account or a profile on this phone ---------- */
  function me() {
    const a = state.account;
    if (a.signedIn && a.profile) return { kind: 'google', name: a.profile.name || 'Google account', avatar: a.profile.avatar || '' };
    if (state.local && state.local.name) return { kind: 'local', name: state.local.name, avatar: '' };
    return { kind: 'none', name: '', avatar: '' };
  }
  function meInner() {
    const m = me();
    if (m.kind === 'none') return icon('user');
    const img = m.avatar && IMG_OK.test(m.avatar) ? `<img src="${esc(m.avatar)}" alt="" referrerpolicy="no-referrer" decoding="async">` : '';
    return esc(firstChar(m.name)) + img;
  }
  const meAvHTML = (cls = '') => `<span class="av me ${cls}" data-me>${meInner()}</span>`;
  function paintMe() {
    $$('[data-me]').forEach((el) => { el.innerHTML = meInner(); });
    const m = me();
    els.meBtn.setAttribute('aria-label', m.name ? `You (${m.name})` : 'You');
  }
  const allSubs = () => {
    const ids = new Set(state.subs.map((s) => s.id));
    return [...state.subs, ...state.gsubs.filter((g) => !ids.has(g.id))];
  };
  const isSubbed = (id) => allSubs().some((s) => s.id === id);

  function renderYou() {
    const m = me();
    const a = state.account;
    const S = state.signin;
    const canGoogle = a.configured && a.allowed;
    const busy = S.stage === 'starting' || S.stage === 'code';
    const googleBtn = canGoogle
      ? `<button class="btn primary wide" type="button" data-sign="in"${busy ? ' disabled' : ''}>Sign in with Google</button>`
      : a.configured
        ? '<p class="you-note">Google sign-in only works on the phone that runs the server.</p>'
        : '<button class="btn wide" type="button" data-sign="help">Set up Google sign-in</button>';
    let title; let sub; let actions;
    if (m.kind === 'google') {
      title = m.name;
      sub = 'Signed in with Google';
      actions = `<button class="btn wide" type="button" data-sign="out">${icon('log-out', 'sm')}Sign out</button>`;
    } else if (m.kind === 'local') {
      title = m.name;
      sub = 'Profile on this phone';
      actions = `${googleBtn}<button class="btn wide" type="button" data-sign="out">Remove profile</button>`;
    } else {
      title = 'Guest';
      sub = canGoogle ? 'Sign in to bring your YouTube subscriptions here.' : 'Add your name below, or set up Google sign-in.';
      actions = `${googleBtn}<form class="you-name" id="nameForm"><div class="field"><label class="sr" for="nameIn">Your name</label><input id="nameIn" maxlength="40" placeholder="Your name" autocomplete="name" enterkeyhint="done"><button class="go" type="submit">Save</button></div></form>`;
    }
    els.youCard.innerHTML = `${meAvHTML('xl')}<div class="you-text"><h2>${esc(title)}</h2><p>${esc(sub)}</p></div><div class="you-actions">${actions}</div>`;
    const n = state.history.length;
    els.hisCount.textContent = n ? `${n} video${n === 1 ? '' : 's'}` : 'Nothing watched yet';
    renderSignin();
  }

  function renderSignin() {
    const S = state.signin;
    els.signin.hidden = S.stage === 'idle';
    if (S.stage === 'idle') { els.signin.innerHTML = ''; return; }
    if (S.stage === 'help') {
      els.signin.innerHTML = `<h3>Set up Google sign-in</h3>
        <p>Pulsewave needs its own free Google client ID before you can sign in. It takes about five minutes, once.</p>
        <ol class="steps">
          <li><span>At console.cloud.google.com, create a project and turn on <b>YouTube Data API v3</b>.</span></li>
          <li><span>Set up the consent screen, add your Google account as a test user, then create an OAuth client of type <b>TVs and Limited Input devices</b>.</span></li>
          <li><span>Put the two keys in a file named <code>.env</code> next to <code>server.js</code>, then restart the server.</span></li>
        </ol>
        <p class="small">The README has the exact lines to paste. Until then you can use a profile on this phone.</p>
        <button class="btn text" type="button" data-sign="cancel">Close</button>`;
    } else if (S.stage === 'starting') {
      els.signin.innerHTML = NATIVE_GOOGLE
        ? '<h3>Sign in with Google</h3><p>Choose your account in the Google window, then allow read-only access to your YouTube.</p><button class="btn text" type="button" data-sign="cancel">Cancel</button>'
        : '<h3>Sign in with Google</h3><p>Asking Google for a sign-in code…</p>';
    } else if (S.stage === 'code') {
      els.signin.innerHTML = `<h3>Sign in with Google</h3>
        <ol class="steps">
          <li><span>Copy this code.</span></li>
          <li><span>Open Google's sign-in page and paste it.</span></li>
          <li><span>Approve read-only access, then come back. Pulsewave signs in by itself.</span></li>
        </ol>
        <div class="code"><span id="codeText">${esc(S.code)}</span><button class="ibtn" type="button" data-sign="copy" aria-label="Copy code">${icon('copy')}</button></div>
        <a class="btn primary" href="${esc(S.url)}" target="_blank" rel="noopener">${icon('external', 'sm')}Open Google</a>
        <button class="btn text" type="button" data-sign="cancel">Cancel</button>`;
    }
  }
  function resetSignin() {
    const S = state.signin;
    clearTimeout(S.timer);
    S.token++;
    S.stage = 'idle';
    S.timer = 0;
    renderYou();
  }
  async function startSignin() {
    const S = state.signin;
    if (S.stage === 'starting' || S.stage === 'code') return;
    S.stage = 'starting';
    const token = ++S.token;
    renderYou();
    if (NATIVE_GOOGLE) {
      try {
        window.Android.googleSignIn();
        S.timer = setTimeout(() => { if (S.token === token && S.stage === 'starting') resetSignin(); }, 3 * 60 * 1000);
      } catch {
        toast('Google sign-in is not available in this app.', 'bad');
        resetSignin();
      }
      return;
    }
    try {
      const d = await api('/api/account/start', { method: 'POST' });
      if (S.token !== token) return;
      S.stage = 'code';
      S.code = d.userCode;
      S.url = /^https:\/\/(www\.)?google\.com\//.test(d.verificationUrl) ? d.verificationUrl : 'https://www.google.com/device';
      S.interval = Math.max(3, Number(d.interval) || 5);
      renderYou();
      S.timer = setTimeout(() => pollSignin(token), S.interval * 1000);
    } catch (e) {
      if (S.token !== token) return;
      toast(errInfo(e, 'Sign-in failed').text, 'bad');
      resetSignin();
    }
  }
  async function pollSignin(token) {
    const S = state.signin;
    if (S.token !== token || S.stage !== 'code') return;
    try {
      const d = await api('/api/account/poll', { method: 'POST' });
      if (S.token !== token) return;
      if (d.status === 'done') { onSignedIn(d.profile); return; }
      if (d.status === 'denied') { toast('Sign-in was cancelled in Google.', 'bad'); resetSignin(); return; }
      if (d.status === 'expired' || d.status === 'none') { toast('That code expired. Start again.', 'bad'); resetSignin(); return; }
    } catch (e) {
      if (S.token !== token) return;
      if (!(e instanceof TypeError)) { toast(e.message, 'bad'); resetSignin(); return; } // a dropped connection is retried
    }
    S.timer = setTimeout(() => pollSignin(token), S.interval * 1000);
  }
  function onSignedIn(profile) {
    Object.assign(state.account, { signedIn: true, profile: profile || { name: '', avatar: '' } });
    resetSignin();
    paintMe();
    toast(`Signed in${state.account.profile.name ? ` as ${state.account.profile.name}` : ''}.`, 'ok');
    loadGoogleSubs();
  }
  async function signOut() {
    const m = me();
    if (m.kind === 'google') {
      if (NATIVE_GOOGLE) store.set('pw.gauth', null);
      else try { await api('/api/account/logout', { method: 'POST' }); } catch { /* signed out here either way */ }
      Object.assign(state.account, { signedIn: false, profile: null });
      setGsubs([]);
    } else {
      state.local = null;
      store.set('pw.profile', null);
    }
    paintMe();
    renderYou();
    refreshSignals();
    toast(m.kind === 'local' ? 'Profile removed.' : 'Signed out.', 'info');
  }
  // keeps the Google channels in memory and on this phone; a changed list makes "For you" start over
  function setGsubs(list) {
    const before = state.gsubs.map((c) => c.id).join();
    state.gsubs = list;
    store.set('pw.gsubs', list.slice(0, 100).map((c) => ({ id: c.id, name: c.name, avatar: c.avatar || '' })));
    if (list.length && !state.catTouched && state.cat === 'all') { state.cat = 'foryou'; renderCats(); loadFeed('foryou'); }
    if (before !== list.map((c) => c.id).join()) {
      const f = feeds.foryou;
      if (f) { f.at = 0; if (state.cat === 'foryou' && !f.loading) loadFeed('foryou'); }
    }
  }
  async function loadGoogleSubs() {
    if (!state.account.signedIn) { setGsubs([]); refreshSignals(); return; }
    try {
      const d = await api('/api/account/subscriptions');
      setGsubs((d.items || []).filter((c) => CH_RE.test(c.id)));
      seedAvatars(state.gsubs);
    } catch (e) {
      if (e.status === 401) {
        Object.assign(state.account, { signedIn: false, profile: null });
        setGsubs([]);
        paintMe();
        renderYou();
        toast('Your Google sign-in ran out. Sign in again.', 'bad');
      } else if (!(e instanceof TypeError)) {
        toast(e.message, 'bad');
      }
    }
    refreshSignals();
  }
  // Android app: what the app sends after Google sign-in (the access token itself never reaches the page)
  let nativeAt = 0;
  function refreshNative(force) {
    if (!NATIVE_GOOGLE || !state.account.signedIn) return;
    if (!force && Date.now() - nativeAt < 10 * 60 * 1000) return;
    nativeAt = Date.now();
    try { window.Android.googleRefresh(); } catch { /* an older app without Google support */ }
  }
  // small event hooks for the feature modules (studio.js)
  const hooks = { watch: [], google: [] };
  const emit = (name, arg) => { for (const fn of hooks[name]) { try { fn(arg); } catch (e) { console.error(e); } } };
  window.__pwGoogle = (raw) => {
    let r;
    try { r = JSON.parse(raw); } catch { return; }
    if (!r || typeof r !== 'object') return;
    if (r.kind === 'comments' || r.kind === 'comment' || r.kind === 'counts' || r.kind === 'upload') { emit('google', r); return; }
    if (r.kind === 'rate' || r.kind === 'rating') { onRateResult(r); return; }
    if (r.interactive && state.signin.stage === 'starting') resetSignin();
    if (!r.interactive && !state.account.signedIn) return; // a quiet refresh that finished after Sign out
    if (r.ok) {
      const p = r.profile || {};
      const profile = {
        name: String(p.name || 'Google account').slice(0, 100),
        avatar: typeof p.avatar === 'string' && IMG_OK.test(p.avatar) ? p.avatar : '',
      };
      const list = (Array.isArray(r.subs) ? r.subs : [])
        .filter((c) => c && typeof c.id === 'string' && CH_RE.test(c.id))
        .slice(0, 100)
        .map((c) => ({ id: c.id, name: String(c.name || '').slice(0, 100), avatar: typeof c.avatar === 'string' && IMG_OK.test(c.avatar) ? c.avatar : '' }));
      Object.assign(state.account, { configured: true, allowed: true, signedIn: true, profile });
      store.set('pw.gauth', profile);
      nativeAt = Date.now();
      seedAvatars(list);
      paintMe();
      setGsubs(list);
      refreshSignals();
      if (r.interactive) toast(`Signed in as ${profile.name}.`, 'ok');
    } else if (r.interactive) {
      // a quiet refresh that fails keeps the remembered account and channels; a tap on "Sign in" explains
      toast(String(r.message || 'Google sign-in failed.').slice(0, 300), r.code === 'CANCELLED' ? 'info' : 'bad');
    }
  };
  async function loadAccount() {
    if (NATIVE_GOOGLE) {
      const saved = store.get('pw.gauth', null);
      if (saved && saved.name) {
        Object.assign(state.account, { configured: true, allowed: true, signedIn: true, profile: { name: String(saved.name), avatar: typeof saved.avatar === 'string' && IMG_OK.test(saved.avatar) ? saved.avatar : '' } });
        paintMe();
        renderYou();
        refreshNative(true);
      } else {
        if (state.gsubs.length) { setGsubs([]); refreshSignals(); }
        paintMe();
        renderYou();
      }
      return;
    }
    try {
      const d = await api('/api/account');
      Object.assign(state.account, { configured: !!d.configured, allowed: d.allowed !== false, signedIn: !!d.signedIn, profile: d.profile || null });
    } catch { /* offline: the You tab still works with a local profile */ }
    paintMe();
    renderYou();
    if (state.account.signedIn) loadGoogleSubs();
    else if (state.gsubs.length) { setGsubs([]); refreshSignals(); }
  }
  // what the app knows about you changed: refresh everything that depends on subscriptions
  function refreshSignals() {
    renderCats();
    renderSubsStrip();
    if (state.view === 'subs') loadSubs();
    renderChStrip();
    renderYou();
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const t = document.createElement('textarea');
      t.value = text;
      t.setAttribute('readonly', '');
      t.style.position = 'fixed';
      t.style.opacity = '0';
      document.body.appendChild(t);
      t.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { /* nothing else to try */ }
      t.remove();
      return ok;
    }
  }
  async function shareLink(title, url) {
    if (navigator.share) {
      try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const copied = await copyText(url);
    toast(copied ? 'Link copied.' : 'Could not copy the link.', copied ? 'ok' : 'bad');
  }

  /* ---------- likes: kept on this phone, and sent to YouTube when signed in through the Android app ---------- */
  const isLiked = (id) => !!state.likes[id];
  function paintLikes() {
    $$('[data-like]').forEach((b) => {
      const on = isLiked(b.dataset.like);
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('is-liked', on);
      const lbl = $('.lbl', b);
      if (lbl) lbl.textContent = on ? 'Liked' : 'Like';
    });
  }
  function setLike(id, on, sync = true) {
    if (on) state.likes[id] = 1; else delete state.likes[id];
    const keys = Object.keys(state.likes);
    if (keys.length > 500) delete state.likes[keys[0]];
    store.set('pw.likes', state.likes);
    paintLikes();
    if (!sync) return;
    if (NATIVE_GOOGLE && state.account.signedIn) {
      try { window.Android.googleRate(id, on ? 'like' : 'none'); } catch { /* an older app without likes */ }
    } else if (on && !store.get('pw.likeHint', false)) {
      store.set('pw.likeHint', true);
      toast(NATIVE_GOOGLE ? 'Liked here. Sign in with Google (You tab) to send likes to YouTube too.' : 'Liked here. Likes reach YouTube only when you sign in with Google in the Android app.', 'info');
    }
  }
  const toggleLike = (id) => { if (ID_RE.test(String(id))) setLike(id, !isLiked(id)); };
  function askRating(id) {
    if (!NATIVE_GOOGLE || !state.account.signedIn) return;
    try { window.Android.googleRating(id); } catch { /* an older app */ }
  }
  function onRateResult(r) {
    if (r.kind === 'rating') {
      // a like made on YouTube shows up here; an unlike elsewhere is not copied (it could be a like that only lives here)
      if (r.ok && ID_RE.test(String(r.id)) && r.rating === 'like' && !isLiked(r.id)) setLike(r.id, true, false);
      return;
    }
    if (!r.ok) toast(`Saved in Pulsewave, but not on YouTube. ${String(r.message || '')}`.trim().slice(0, 300), r.code === 'CANCELLED' ? 'info' : 'bad');
  }

  /* ---------- screens (tabs) ---------- */
  let swapTimer = 0;
  // Shorts is a full-screen layer over whichever tab you came from, so "the section on screen" is remembered in state.under
  const shownSection = () => (state.view === 'shorts' ? state.under : state.view);
  function updateNav() {
    const base = state.view === 'channel' ? state.channelFrom : state.view;
    const cur = base === 'history' ? 'you' : base;
    $$('button[data-view]', els.nav).forEach((b) => b.setAttribute('aria-current', b.dataset.view === cur ? 'page' : 'false'));
  }
  function swapSections(fromName, toName) {
    const from = $(`#view-${fromName}`);
    from.classList.remove('is-active');
    from.classList.add('is-leaving');
    clearTimeout(swapTimer);
    swapTimer = setTimeout(() => {
      const cur = shownSection();
      $$('.view').forEach((v) => {
        if (v.id !== `view-${cur}`) { v.hidden = true; v.classList.remove('is-active', 'is-leaving'); }
      });
      const to = $(`#view-${cur}`);
      to.hidden = false;
      window.scrollTo(0, 0);
      requestAnimationFrame(() => requestAnimationFrame(() => to.classList.add('is-active')));
      swapTimer = 0;
    }, reduce ? 0 : 150);
  }
  function showView(name) {
    if (state.view === name) return;
    const prev = state.view;
    const fromSec = shownSection();
    state.view = name;
    if (name === 'shorts') state.under = fromSec;
    const toSec = shownSection();
    updateNav();
    if (prev === 'shorts') SH.scrollTop = els.shPager.scrollTop;
    syncChrome();
    if (prev === 'shorts' && name !== 'shorts') leaveShorts();
    if (name === 'shorts') enterShorts();
    if (fromSec === toSec) return;
    swapSections(fromSec, toSec);
    if (toSec === 'home') loadFeed(state.cat);
    if (toSec === 'subs') loadSubs();
    if (toSec === 'history') renderHistory();
    if (toSec === 'downloads') renderDownloads();
    if (toSec === 'you') renderYou();
  }
  // from anywhere (watch page, search, Shorts) to a tab
  function goView(name) {
    if (state.search.open) closeSearch();
    if (state.watchOpen && !state.mini) minimizeWatch();
    if (name === 'shorts' && state.watchOpen) closeWatch(); // the Shorts player and the video player never play together
    if (state.view === name && name !== 'channel') { if (name !== 'shorts') window.scrollTo(0, 0); return; }
    showView(name);
  }
  $$('button[data-view]', els.nav).forEach((b) => b.addEventListener('click', () => goView(b.dataset.view)));
  $('#goHome').addEventListener('click', () => goView('home'));
  $('#subsGo').addEventListener('click', () => goView('home'));
  $('#hisGo').addEventListener('click', () => goView('home'));
  $('#hisBack').addEventListener('click', () => showView('you'));
  $('#goHistory').addEventListener('click', () => showView('history'));
  $('#meBtn').addEventListener('click', () => goView('you'));
  $('#logo').addEventListener('click', (e) => { e.preventDefault(); goView('home'); });

  // the liquid background drifts a little as you scroll (never on its own)
  let driftFrame = 0;
  addEventListener('scroll', () => {
    if (driftFrame || document.documentElement.dataset.glass === 'off') return;
    driftFrame = requestAnimationFrame(() => {
      driftFrame = 0;
      els.bg.style.setProperty('--p', (1 - Math.exp(-scrollY / 1400)).toFixed(3));
    });
  }, { passive: true });

  /* ---------- home feed ---------- */
  const hasSignals = () => state.history.length > 0 || allSubs().length > 0;
  const catList = () => (hasSignals() ? [['foryou', 'For you'], ...CATS] : CATS);
  function renderCats() {
    let switched = false;
    if (state.cat === 'foryou' && !hasSignals()) { state.cat = 'all'; switched = true; }
    els.cats.innerHTML = catList().map(([k, label]) => `<button class="cat" type="button" data-cat="${k}" aria-pressed="${k === state.cat}">${label}</button>`).join('');
    if (switched && shownSection() === 'home') loadFeed(state.cat);
  }
  function paintFeed() {
    const f = feeds[state.cat];
    if (!f || (f.loading && !f.items.length)) { els.feed.innerHTML = skelHTML(3); renderChStrip(); return; }
    if (f.error && !f.items.length) { els.feed.innerHTML = stateHTML('alert', f.error.title, f.error.text, 'data-feed-retry'); renderChStrip(); return; }
    if (!f.items.length) { els.feed.innerHTML = stateHTML('film', 'No videos found', 'Try another category.', 'data-feed-retry'); renderChStrip(); return; }
    const more = f.n < 48 && state.cat !== 'foryou'
      ? `<button class="btn wide more" type="button" data-feed-more${f.loading ? ' disabled' : ''}>${f.loading ? 'Loading…' : 'Show more'}</button>`
      : '';
    setHTML(els.feed, listHTML(f.items, { still: f.painted }) + more);
    f.painted = true;
    renderChStrip();
  }
  async function loadFeed(cat = state.cat, more = false) {
    const f = feeds[cat] || (feeds[cat] = { items: [], n: 0, at: 0, loading: false, error: null, painted: false });
    if (f.loading) { if (cat === state.cat) paintFeed(); return; }
    if (!more && f.items.length && Date.now() - f.at < 10 * 60 * 1000) { if (cat === state.cat) paintFeed(); return; }
    const n = cat === 'foryou' ? 30 : more ? Math.min(f.n + 12, 48) : 18;
    f.loading = true;
    f.error = null;
    if (cat === state.cat) paintFeed();
    try {
      if (cat === 'foryou') {
        f.items = await buildForYou((items) => { f.items = items; if (cat === state.cat) paintFeed(); });
      } else {
        const d = await api(`/api/feed?cat=${encodeURIComponent(cat)}&n=${n}`);
        f.items = d.items || [];
      }
      f.n = n;
      f.at = Date.now();
    } catch (e) {
      f.error = errInfo(e, "Couldn't load videos");
      if (f.items.length) toast(f.error.text, 'bad');
    } finally {
      f.loading = false;
      if (cat === state.cat) paintFeed();
    }
  }
  function setCat(cat) {
    state.catTouched = true;
    if (cat === state.cat) return;
    state.cat = cat;
    renderCats();
    loadFeed(cat);
  }

  // "For you": new videos from your channels, more like what you watched lately, and the general feed as a top-up.
  // Pieces show up as they arrive, so the page is never empty for long.
  async function buildForYou(onUpdate) {
    const watched = new Set(state.history.map((h) => h.id));
    const lists = { subs: [], rel: [], gen: [] };
    const merge = () => {
      const all = [...lists.subs, ...lists.rel, lists.gen];
      const seen = new Set();
      const out = [];
      for (let i = 0; i < 8; i++) {
        for (const l of all) {
          const it = l[i];
          if (it && !seen.has(it.id) && !watched.has(it.id)) { seen.add(it.id); out.push(it); }
        }
      }
      return out.slice(0, 30);
    };
    const tick = () => { const m = merge(); if (m.length) onUpdate(m); };
    const picks = allSubs().slice(0, 12).sort(() => Math.random() - 0.5).slice(0, 4);
    const jobs = [
      api('/api/feed?cat=all&n=18').then((d) => { lists.gen = d.items || []; tick(); }),
      ...state.history.slice(0, 2).map((h) => api(`/api/related?id=${h.id}&q=${encodeURIComponent(h.title)}`)
        .then((d) => { lists.rel.push((d.items || []).slice(0, 8)); tick(); })),
      (async () => {
        for (let i = 0; i < picks.length; i += 2) {
          const batch = await Promise.allSettled(picks.slice(i, i + 2).map((s) => fetchChannel(s.id, 5)));
          batch.forEach((r) => { if (r.status === 'fulfilled') lists.subs.push(r.value.items.slice(0, 4)); });
          tick();
        }
      })(),
    ];
    const res = await Promise.allSettled(jobs);
    const items = merge();
    if (!items.length) {
      const bad = res.find((r) => r.status === 'rejected');
      throw bad ? bad.reason : new Error('No videos found.');
    }
    return items;
  }

  // "Channels for you": logos of channels behind what you watched and what is on the page (not subscribed yet)
  function suggestChannels() {
    const have = new Set(allSubs().map((s) => s.id));
    const seen = new Set();
    const out = [];
    const add = (id, name) => {
      if (CH_RE.test(id || '') && name && !have.has(id) && !seen.has(id)) { seen.add(id); out.push({ id, name }); }
    };
    state.history.slice(0, 8).forEach((h) => add(h.channelId, h.channel));
    [feeds[state.cat], feeds.all].forEach((f) => ((f && f.items) || []).forEach((it) => add(it.channelId, it.channel)));
    return out.slice(0, 12);
  }
  function renderChStrip() {
    const list = suggestChannels();
    els.forYou.hidden = !list.length;
    if (!list.length) { els.chStrip.dataset.sig = ''; return; }
    const sig = list.map((c) => c.id).join();
    if (els.chStrip.dataset.sig === sig) return; // same logos: keep the scroll position
    els.chStrip.dataset.sig = sig;
    els.chStrip.innerHTML = `<button class="sub-ch" type="button" data-go="you" aria-label="You">${meAvHTML()}<span>You</span></button>`
      + list.map((c) => `<button class="sub-ch" type="button" data-ch="${c.id}" data-name="${esc(c.name)}">${avHTML(c.id, c.name)}<span>${esc(c.name)}</span></button>`).join('');
    list.slice(0, 10).forEach((c) => wantAvatar(c.id, true));
  }

  /* ---------- search ---------- */
  let remoteSuggest = [];
  let sgTimer = 0;
  let sgCtl = null;

  function openSearch(prefill = '') {
    const S = state.search;
    if (S.open) return;
    if (state.watchOpen && !state.mini) minimizeWatch();
    S.open = true;
    S.items = [];
    S.q = '';
    S.n = 0;
    remoteSuggest = [];
    els.q.value = prefill;
    els.field.classList.toggle('has-text', !!prefill);
    setSearchMode('typing');
    els.spage.classList.add('open');
    syncChrome();
    setTimeout(() => { if (S.open) els.q.focus({ preventScroll: true }); }, reduce ? 0 : 230);
  }
  function closeSearch() {
    const S = state.search;
    if (!S.open) return;
    S.open = false;
    if (S.ctl) S.ctl.abort();
    clearTimeout(sgTimer);
    els.q.blur();
    els.spage.classList.remove('open');
    syncChrome();
  }
  function setSearchMode(mode) {
    state.search.mode = mode;
    els.sSuggest.hidden = mode !== 'typing';
    els.sResults.hidden = mode !== 'results';
    if (mode === 'typing') renderSuggest(els.q.value, remoteSuggest);
    els.sBody.scrollTop = 0;
  }
  // Back inside the search page: results -> suggestions are one level, leaving is another.
  function searchBack() {
    const S = state.search;
    if (S.mode === 'typing' && S.items.length && S.q) {
      els.q.value = S.q;
      els.field.classList.add('has-text');
      els.q.blur();
      setSearchMode('results');
      return;
    }
    closeSearch();
  }

  function renderSuggest(value, remote) {
    const q = value.trim().toLowerCase();
    const recent = state.recent.filter((r) => !q || r.toLowerCase().includes(q)).slice(0, 6);
    const more = remote.filter((s) => !recent.some((r) => r.toLowerCase() === s.toLowerCase())).slice(0, 8);
    if (!recent.length && !more.length) {
      els.sSuggest.innerHTML = `<p class="fine" style="margin-top:8px">${q ? 'Press Search to look for this.' : 'Search for a video, song or artist.'}</p>`;
      return;
    }
    const row = (text, kind) => `<li class="sg-row"><button class="sg-open" type="button" data-sq="${esc(text)}">${icon(kind === 'recent' ? 'history' : 'search', 'sm')}<span>${esc(text)}</span></button>${kind === 'recent'
      ? `<button class="sg-rm" type="button" data-rm="${esc(text)}" aria-label="Remove ${esc(text)} from recent searches">${icon('x', 'sm')}</button>` : ''}</li>`;
    els.sSuggest.innerHTML = `<ul class="list still">${recent.map((t) => row(t, 'recent')).join('')}${more.map((t) => row(t, 'remote')).join('')}</ul>`;
  }
  function saveRecent(q) {
    state.recent = [q, ...state.recent.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 10);
    store.set('pw.recent', state.recent);
  }
  function removeRecent(q) {
    state.recent = state.recent.filter((x) => x !== q);
    store.set('pw.recent', state.recent);
    renderSuggest(els.q.value, remoteSuggest);
  }

  function onType() {
    const S = state.search;
    const v = els.q.value;
    els.field.classList.toggle('has-text', !!v);
    if (S.mode !== 'typing') setSearchMode('typing');
    const lower = v.trim().toLowerCase();
    remoteSuggest = remoteSuggest.filter((s) => s.toLowerCase().startsWith(lower));
    renderSuggest(v, remoteSuggest);
    clearTimeout(sgTimer);
    if (lower.length < 2) { remoteSuggest = []; return; }
    sgTimer = setTimeout(async () => {
      if (sgCtl) sgCtl.abort();
      const ctl = (sgCtl = new AbortController());
      try {
        const d = await api(`/api/suggest?q=${encodeURIComponent(v.trim())}`, { signal: ctl.signal });
        if (els.q.value.trim() === v.trim() && S.mode === 'typing') {
          remoteSuggest = d.items || [];
          renderSuggest(els.q.value, remoteSuggest);
        }
      } catch { /* suggestions are optional */ }
    }, 200);
  }

  async function runSearch(raw, more = false) {
    const q = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!q) { els.q.focus(); return; }
    const S = state.search;
    if (!S.open) openSearch();
    els.q.value = q;
    els.field.classList.add('has-text');
    els.q.blur();
    const extend = more && S.q === q;
    const n = extend ? Math.min(S.n + 15, 50) : 24;
    if (S.ctl) S.ctl.abort();
    const ctl = (S.ctl = new AbortController());
    S.q = q;
    setSearchMode('results');
    if (!extend) {
      S.items = [];
      els.sResults.innerHTML = `<p class="res-head">Searching YouTube…</p>${skelHTML(3)}`;
    } else {
      const b = $('[data-search-more]', els.sResults);
      if (b) { b.disabled = true; b.textContent = 'Loading…'; }
    }
    try {
      const d = await api(`/api/search?q=${encodeURIComponent(q)}&n=${n}`, { signal: ctl.signal });
      S.items = d.items || [];
      S.n = n;
      saveRecent(q);
      paintResults(extend);
    } catch (e) {
      if (e.name === 'AbortError') return;
      const info = errInfo(e, "Search didn't work");
      if (extend) { toast(info.text, 'bad'); paintResults(true); return; }
      els.sResults.innerHTML = stateHTML('alert', info.title, info.text, 'data-search-retry');
    }
  }
  function paintResults(still) {
    const S = state.search;
    if (!S.items.length) {
      els.sResults.innerHTML = stateHTML('search', `No results for “${S.q}”`, 'Check the spelling, or try the artist and the song name together.');
      return;
    }
    const more = S.n < 50 ? '<button class="btn wide more" type="button" data-search-more>Show more</button>' : '';
    setHTML(els.sResults, `<p class="res-head">${S.items.length} results for <b>${esc(S.q)}</b></p>${listHTML(S.items, { still })}${more}`);
  }

  $('#sform').addEventListener('submit', (e) => { e.preventDefault(); runSearch(els.q.value); });
  els.q.addEventListener('input', onType);
  els.q.addEventListener('focus', () => {
    const S = state.search;
    if (S.open && S.mode === 'results') setSearchMode('typing');
  });
  $('#clear').addEventListener('click', () => {
    els.q.value = '';
    els.field.classList.remove('has-text');
    remoteSuggest = [];
    els.q.focus();
    onType();
  });
  $('#sBack').addEventListener('click', searchBack);
  $('#openSearch').addEventListener('click', () => openSearch());

  /* ---------- history ---------- */
  function addHistory(item) {
    const had = hasSignals();
    state.history = [slim(item), ...state.history.filter((h) => h.id !== item.id)].slice(0, 60);
    store.set('pw.history', state.history);
    if (!had) renderCats(); // the "For you" chip appears once there is something to base it on
  }
  function renderHistory() {
    const has = state.history.length > 0;
    els.hisHead.hidden = !has;
    els.hisEmpty.hidden = has;
    els.hisList.innerHTML = has ? listHTML(state.history, { compact: true, still: true }) : '';
  }
  $('#clearHistory').addEventListener('click', () => {
    state.history = [];
    store.set('pw.history', []);
    renderHistory();
    renderCats();
    renderChStrip();
    toast('History cleared.', 'info');
  });

  /* ---------- channels + subscriptions ---------- */
  const chCache = new Map();
  async function fetchChannel(id, n) {
    const key = `${id}|${n}`;
    const hit = chCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
    const data = await api(`/api/channel/${id}?n=${n}`);
    chCache.set(key, { at: Date.now(), data });
    if (data && data.id) putAvatar(data.id, data.avatar || '', data.name || '');
    return data;
  }
  function paintSubButtons() {
    $$('[data-sub]').forEach((b) => {
      if (b.closest('#chHead')) return;
      const subbed = isSubbed(b.dataset.sub);
      b.textContent = subbed ? 'Subscribed' : 'Subscribe';
      b.classList.toggle('primary', !subbed);
    });
  }
  function toggleSub(id, name) {
    if (!CH_RE.test(id)) return;
    const label = name || 'this channel';
    if (state.subs.some((s) => s.id === id)) {
      state.subs = state.subs.filter((s) => s.id !== id);
      toast(`Unsubscribed from ${label}.`, 'info');
    } else if (state.gsubs.some((g) => g.id === id)) {
      toast('You subscribed to this on YouTube. Change it there.', 'info');
      return;
    } else {
      state.subs = [{ id, name: name || '' }, ...state.subs].slice(0, 40);
      toast(`Subscribed to ${label}.`, 'ok');
    }
    store.set('pw.subs', state.subs);
    paintSub();
    paintSubButtons();
    if (state.view === 'channel') paintChHead();
    renderCats();
    renderSubsStrip();
    renderChStrip();
    if (state.view === 'subs') loadSubs();
  }

  let chState = null; // { id, name }
  let chToken = 0;
  function paintChHead() {
    if (!chState) return;
    const { id, name } = chState;
    const subbed = isSubbed(id);
    els.chHead.innerHTML = `${avHTML(id, name, 'lg')}
      <div class="ch-text"><h2>${esc(name || 'Channel')}</h2><p>${subbed ? 'You are subscribed' : 'Newest videos'}</p></div>
      <button class="btn${subbed ? '' : ' primary'}" type="button" data-sub="${id}" data-name="${esc(name)}">${subbed ? 'Subscribed' : 'Subscribe'}</button>`;
    wantAvatar(id, true);
  }
  async function openChannel(id, name = '') {
    if (!CH_RE.test(id)) return;
    if (state.watchOpen && !state.mini) minimizeWatch();
    if (state.search.open) closeSearch();
    if (state.view !== 'channel') state.channelFrom = state.view;
    const token = ++chToken;
    chState = { id, name };
    paintChHead();
    els.chList.innerHTML = skelHTML(3);
    showView('channel');
    try {
      const d = await fetchChannel(id, 24);
      if (token !== chToken) return;
      chState.name = d.name || name;
      paintChHead();
      if (d.items.length) setHTML(els.chList, listHTML(d.items));
      else els.chList.innerHTML = stateHTML('film', 'No videos here', 'This channel has no public videos.');
    } catch (e) {
      if (token !== chToken) return;
      const info = errInfo(e, "Couldn't load this channel");
      els.chList.innerHTML = stateHTML('alert', info.title, info.text, 'data-ch-retry');
    }
  }
  $('#chBack').addEventListener('click', () => showView(state.channelFrom || 'home'));

  let subsToken = 0;
  function renderSubsStrip() {
    const subs = allSubs().slice(0, 40);
    els.subsStrip.hidden = !subs.length;
    els.subsStrip.innerHTML = subs.length
      ? `<button class="sub-ch" type="button" data-go="you" aria-label="You">${meAvHTML()}<span>You</span></button>`
        + subs.map((s) => `<button class="sub-ch" type="button" data-ch="${s.id}" data-name="${esc(s.name)}">${avHTML(s.id, s.name)}<span>${esc(s.name || 'Channel')}</span></button>`).join('')
      : '';
    subs.slice(0, 14).forEach((s) => wantAvatar(s.id, true));
  }
  function paintSubsFeed(lists, done) {
    const items = [];
    const seen = new Set();
    for (let i = 0; i < 6; i++) {
      for (const l of lists) {
        const it = l[i];
        if (it && !seen.has(it.id)) { seen.add(it.id); items.push(it); }
      }
    }
    if (!items.length) {
      els.subsFeed.innerHTML = done ? stateHTML('film', 'No videos to show', "We couldn't load videos for your channels. Try again in a moment.", 'data-subs-retry') : skelHTML(3);
      return;
    }
    setHTML(els.subsFeed, listHTML(items, { still: true }));
  }
  async function loadSubs() {
    refreshNative(false);
    renderSubsStrip();
    const subs = allSubs();
    els.subsEmpty.hidden = subs.length > 0;
    if (!subs.length) { els.subsFeed.innerHTML = ''; return; }
    const token = ++subsToken;
    const picks = subs.slice(0, 8);
    const lists = [];
    els.subsFeed.innerHTML = skelHTML(3);
    for (let i = 0; i < picks.length; i += 2) {
      const batch = await Promise.allSettled(picks.slice(i, i + 2).map((s) => fetchChannel(s.id, 6)));
      if (token !== subsToken) return;
      batch.forEach((r) => { if (r.status === 'fulfilled') lists.push(r.value.items); });
      paintSubsFeed(lists, i + 2 >= picks.length);
    }
  }

  /* ---------- watch page ---------- */
  const chIdNow = () => (W && ((W.info && W.info.channelId) || W.item.channelId)) || '';
  const chNameNow = () => (W && ((W.info && W.info.channel) || W.item.channel)) || '';

  function paintWatch() {
    if (!W) return;
    const it = W.item;
    const info = W.info;
    const channel = chNameNow();
    const views = (info && info.views) || it.views;
    const parts = [fmtViews(views), info ? fmtAgo(info.uploadDate) : '', info && info.likes ? `${compactNum.format(info.likes)} likes` : ''];
    els.wTitle.textContent = it.title;
    els.wMeta.textContent = parts.filter(Boolean).join(' · ');
    els.mTitle.textContent = it.title;
    els.mMeta.textContent = channel;
    els.wAv.innerHTML = avHTML(chIdNow(), channel);
    wantAvatar(chIdNow(), true);
    els.wChName.textContent = channel || 'Channel';
    els.wChSub.textContent = info ? fmtSubs(info.subscribers) : '';
    els.wLike.dataset.like = it.id;
    els.wSend.dataset.send = it.id;
    paintLikes();
    els.wYt.href = watchUrl(it.id);
    els.wErrYt.href = watchUrl(it.id);
    paintSub();
    paintDl();
    const text = info ? info.description.trim() : '';
    els.wDescWrap.hidden = !text;
    if (text) {
      els.wDesc.textContent = text;
      els.wDescWrap.classList.remove('open');
      els.wMore.setAttribute('aria-expanded', 'false');
      els.wMore.textContent = 'More';
      requestAnimationFrame(() => { els.wMore.hidden = els.wDesc.scrollHeight <= els.wDesc.clientHeight + 1; });
    }
  }
  function paintSub() {
    const id = chIdNow();
    const subbed = !!id && isSubbed(id);
    els.wSub.disabled = !id;
    els.wSub.setAttribute('aria-pressed', String(subbed));
    els.wSub.classList.toggle('primary', !subbed);
    els.wSub.textContent = subbed ? 'Subscribed' : 'Subscribe';
    els.wAv.tabIndex = id ? 0 : -1;
  }
  function paintDl() {
    if (!W) return;
    const vid = W.item.id;
    const active = state.downloads.find((d) => d.vid === vid && isActive(d));
    const done = !active && state.downloads.find((d) => d.vid === vid && d.status === 'done' && Date.now() - (d.doneAt || 0) < 10 * 60 * 1000);
    const b = els.wDl;
    const lbl = $('.lbl', b);
    const use = $('use', b);
    if (active) {
      b.dataset.state = 'busy';
      b.style.setProperty('--p', active.percent);
      lbl.textContent = active.status === 'queued' ? 'Queued' : active.status === 'processing' ? 'Converting' : `${Math.round(active.percent)}%`;
      use.setAttribute('href', `#i-${typeIcon(active.type)}`);
    } else if (done) {
      b.dataset.state = 'done';
      b.style.setProperty('--p', 0);
      lbl.textContent = 'Saved';
      use.setAttribute('href', '#i-check');
    } else {
      delete b.dataset.state;
      b.style.setProperty('--p', 0);
      lbl.textContent = 'Download';
      use.setAttribute('href', '#i-download');
    }
  }

  // one place that decides which parts of the page can be reached, scrolled and focused
  function syncChrome() {
    const full = state.watchOpen && !state.mini;
    const modal = full || state.search.open || state.social;
    els.watch.classList.toggle('open', state.watchOpen);
    els.watch.classList.toggle('mini', state.watchOpen && state.mini);
    document.body.classList.toggle('has-mini', state.watchOpen && state.mini);
    document.body.classList.toggle('searching', state.search.open);
    document.body.classList.toggle('lock', modal || !!state.sheet);
    const inShorts = state.view === 'shorts';
    document.body.classList.toggle('in-shorts', inShorts);
    els.shorts.hidden = !inShorts;
    els.shorts.inert = !inShorts || modal;
    els.app.inert = modal || inShorts;
    els.nav.inert = modal;
    els.watch.inert = !state.watchOpen || state.search.open || state.social;
    els.spage.inert = !state.search.open;
    els.wExpand.tabIndex = state.watchOpen && state.mini ? 0 : -1;
    paintMiniControls();
  }
  function paintMiniControls() {
    const playing = state.playing;
    $('use', els.mToggle).setAttribute('href', playing ? '#i-pause' : '#i-play');
    els.mToggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function openWatch(raw) {
    if (!raw || !ID_RE.test(raw.id)) return;
    if (state.search.open) closeSearch();
    if (state.view === 'shorts') showView(state.under === 'shorts' ? 'home' : state.under);
    if (W && W.item.id === raw.id) { expandWatch(); return; }
    const item = slim(raw);
    W = { item, info: null, next: [], token: ++watchToken };
    const token = W.token;
    addHistory(item);
    askRating(item.id);
    paintWatch();
    emit('watch', item);
    els.wBody.scrollTop = 0;
    mountPlayer(item.id);
    state.watchOpen = true;
    state.mini = false;
    syncChrome();
    setTimeout(() => { if (state.watchOpen && !state.mini) $('#wMin').focus({ preventScroll: true }); }, reduce ? 0 : 260);
    const bare = item.title === 'Untitled' || !item.channel; // opened from a link, so details come first
    if (bare) loadInfo(token).then(() => loadNext(token));
    else { loadInfo(token); loadNext(token); }
  }
  function expandWatch() {
    if (!state.watchOpen || !state.mini) return;
    state.mini = false;
    syncChrome();
    setTimeout(() => { if (state.watchOpen && !state.mini) $('#wMin').focus({ preventScroll: true }); }, reduce ? 0 : 260);
  }
  function minimizeWatch() {
    if (!state.watchOpen || state.mini) return;
    state.mini = true;
    syncChrome();
  }
  function closeWatch() {
    if (!state.watchOpen) return;
    state.watchOpen = false;
    state.mini = false;
    state.playing = false;
    unmountPlayer();
    W = null;
    syncChrome();
  }

  async function loadInfo(token) {
    const id = W && W.item.id;
    if (!id) return;
    try {
      const d = await api(`/api/video/${id}`);
      if (!W || W.token !== token) return;
      W.info = d;
      if (W.item.title === 'Untitled' && d.title) W.item.title = d.title;
      if (d.channel) W.item.channel = d.channel;
      if (d.channelId) W.item.channelId = d.channelId;
      if (!W.item.durationText && d.durationText) W.item.durationText = d.durationText;
      addHistory(W.item);
      paintWatch();
    } catch { /* details are a bonus: the video still plays */ }
  }
  async function loadNext(token) {
    if (!W) return;
    const { id, title } = W.item;
    els.wNext.innerHTML = skelHTML(3, true);
    try {
      const d = await api(`/api/related?id=${id}&q=${encodeURIComponent(title)}`);
      if (!W || W.token !== token) return;
      W.next = d.items || [];
      els.wNext.innerHTML = W.next.length ? listHTML(W.next, { compact: true }) : stateHTML('film', 'No suggestions', 'Search for something else to keep watching.');
    } catch (e) {
      if (!W || W.token !== token) return;
      const info = errInfo(e, "Couldn't load suggestions");
      els.wNext.innerHTML = stateHTML('alert', info.title, info.text, 'data-next-retry');
    }
  }
  function playNext() {
    if (!W || !state.autoplay) return;
    const next = W.next.find((it) => it.id !== W.item.id);
    if (next) openWatch(next);
  }

  /* ---------- the player (YouTube's own embedded player) ---------- */
  const embedUrl = (id) => `${YT_ORIGIN}/embed/${id}?${new URLSearchParams({
    autoplay: '1', playsinline: '1', rel: '0', modestbranding: '1', enablejsapi: '1', fs: '1', iv_load_policy: '3', origin: location.origin,
  })}`;

  function postTo(target, msg) {
    if (!target) return;
    try { target.frame.contentWindow.postMessage(JSON.stringify(msg), YT_ORIGIN); } catch { /* frame not ready */ }
  }
  const post = (msg) => postTo(player, msg);
  function mountPlayer(id) {
    unmountPlayer();
    els.wErr.hidden = true;
    const f = document.createElement('iframe');
    f.src = embedUrl(id);
    f.title = 'Video player';
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    const mine = { frame: f, gotMsg: false };
    player = mine;
    state.playing = true; // it starts by itself (autoplay); the player's own reports correct this
    paintMiniControls();
    // ask the player to report its state; repeat until it answers
    const hello = () => { if (player === mine && !mine.gotMsg) post({ event: 'listening', id: 1, channel: 'widget' }); };
    f.addEventListener('load', () => { hello(); [400, 1200, 2600].forEach((ms) => setTimeout(hello, ms)); });
    els.wFrame.replaceChildren(f);
  }
  function unmountPlayer() {
    player = null;
    els.wFrame.replaceChildren();
  }
  function setPlayerState(s) {
    state.playing = s === 1 || s === 3;
    paintMiniControls();
    if (s === 0) playNext();
  }
  function showPlayerError(code) {
    const msg = {
      100: 'This video was removed or is private.',
      101: "The owner doesn't allow this video to play outside YouTube.",
      150: "The owner doesn't allow this video to play outside YouTube.",
      153: "YouTube couldn't check where this player is running. Open the video on YouTube instead.",
    }[code] || "This video can't be played here.";
    els.wErrText.textContent = msg;
    els.wErr.hidden = false;
    state.playing = false;
    paintMiniControls();
  }
  addEventListener('message', (e) => {
    const which = player && e.source === player.frame.contentWindow ? 'watch'
      : SH.frame && e.source === SH.frame.frame.contentWindow ? 'short' : '';
    if (!which) return;
    let d = e.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
    if (!d || typeof d !== 'object') return;
    const st = d.event === 'onStateChange' && typeof d.info === 'number' ? d.info
      : d.event === 'infoDelivery' && d.info && typeof d.info.playerState === 'number' ? d.info.playerState : null;
    if (which === 'watch') {
      player.gotMsg = true;
      if (st !== null) setPlayerState(st);
      else if (d.event === 'onError') showPlayerError(d.info);
    } else {
      SH.frame.gotMsg = true;
      if (st !== null) { SH.playing = st === 1 || st === 3; paintShortState(); }
      else if (d.event === 'onError') { toast("This Short can't be played here.", 'bad'); nextShort(); }
    }
  });

  $('#wMin').addEventListener('click', minimizeWatch);
  els.wExpand.addEventListener('click', expandWatch);
  $('.w-mini-text', els.watch).addEventListener('click', expandWatch);
  $('#mClose').addEventListener('click', closeWatch);
  els.mToggle.addEventListener('click', () => {
    post({ event: 'command', func: state.playing ? 'pauseVideo' : 'playVideo', args: [] });
    state.playing = !state.playing;
    paintMiniControls();
  });
  $('#wErrRetry').addEventListener('click', () => { if (W) mountPlayer(W.item.id); });
  els.wMore.addEventListener('click', () => {
    const open = els.wDescWrap.classList.toggle('open');
    els.wMore.setAttribute('aria-expanded', String(open));
    els.wMore.textContent = open ? 'Less' : 'More';
  });
  const paintAutoplay = () => [els.autoplay, els.autoplay2].forEach((b) => b.setAttribute('aria-checked', String(state.autoplay)));
  const toggleAutoplay = () => { state.autoplay = !state.autoplay; store.set('pw.autoplay', state.autoplay); paintAutoplay(); };
  els.autoplay.addEventListener('click', toggleAutoplay);
  els.autoplay2.addEventListener('click', toggleAutoplay);
  els.wSub.addEventListener('click', () => toggleSub(chIdNow(), chNameNow()));
  const openWatchChannel = () => { const id = chIdNow(); if (id) openChannel(id, chNameNow()); };
  els.wAv.addEventListener('click', openWatchChannel);
  $('#wChBtn').addEventListener('click', openWatchChannel);
  els.wDl.addEventListener('click', () => {
    if (!W) return;
    if (els.wDl.dataset.state) { goView('downloads'); return; }
    openSheet(W.item);
  });
  $('#wShare').addEventListener('click', () => { if (W) shareLink(W.item.title, watchUrl(W.item.id)); });

  /* ---------- Shorts ---------- */
  // YouTube has no public Shorts feed, so these come from searches for short videos (see README).
  // Only the Short on screen has a player; the others show their picture.
  const SH = { items: [], seen: new Set(), p: Math.floor(Math.random() * 15), loading: false, active: -1, frame: null, playing: false, mountT: 0, io: null, scrollTop: 0, interestN: 0 };
  const SH_MAX = 120;
  const shortEmbed = (id) => `${YT_ORIGIN}/embed/${id}?${new URLSearchParams({
    autoplay: '1', playsinline: '1', controls: '0', loop: '1', playlist: id, rel: '0', modestbranding: '1', enablejsapi: '1',
    fs: '0', iv_load_policy: '3', disablekb: '1', origin: location.origin,
  })}`;

  // something you care about, to search Shorts for: recent searches, channels you follow or watched
  function interestQuery() {
    const pool = [
      ...state.recent.slice(0, 3),
      ...allSubs().slice(0, 4).map((s) => s.name),
      ...state.history.slice(0, 3).map((h) => h.channel),
    ].map((t) => String(t || '').trim()).filter(Boolean);
    const uniq = [...new Set(pool)];
    if (!uniq.length) return '';
    return uniq[SH.interestN++ % uniq.length].slice(0, 50);
  }

  function shortPageHTML(it, i) {
    const subbed = it.channelId && isSubbed(it.channelId);
    const ch = it.channelId
      ? `<button class="av-btn" type="button" data-ch="${it.channelId}" data-name="${esc(it.channel)}" aria-label="Open channel ${esc(it.channel)}">${avHTML(it.channelId, it.channel)}</button>
         <button class="name" type="button" data-ch="${it.channelId}" data-name="${esc(it.channel)}">${esc(it.channel)}</button>
         <button class="btn${subbed ? '' : ' primary'}" type="button" data-sub="${it.channelId}" data-name="${esc(it.channel)}">${subbed ? 'Subscribed' : 'Subscribe'}</button>`
      : `${avHTML('', it.channel)}<span class="name">${esc(it.channel || 'Short')}</span>`;
    return `<article class="sh-page" data-i="${i}" data-id="${it.id}" aria-label="Short ${i + 1}" inert>
      <div class="sh-stage">
        <img class="sh-poster" src="${esc(thumbOf(it.id))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">
        <div class="sh-frame"></div>
        <button class="sh-tap" type="button" data-sh="tap" aria-label="Play or pause"></button>
        <div class="sh-state"><span class="glass">${icon('play')}</span></div>
        <div class="sh-info glass">
          <div class="sh-ch">${ch}</div>
          <p class="sh-title">${esc(it.title)}</p>
        </div>
        <div class="sh-rail">
          <button class="ibtn glass${isLiked(it.id) ? ' is-liked' : ''}" type="button" data-like="${it.id}" aria-pressed="${isLiked(it.id)}" aria-label="Like this Short">${icon('thumbs-up')}</button>
          <button class="ibtn glass" type="button" data-send="${it.id}" aria-label="Send this Short to a friend">${icon('send')}</button>
          <button class="ibtn glass" type="button" data-story="${it.id}" data-title="${esc(it.title)}" data-channel="${esc(it.channel || '')}" aria-label="Add this Short to your story">${icon('image')}</button>
          <button class="ibtn glass" type="button" data-dl="${it.id}" aria-label="Download this Short">${icon('download')}</button>
          <button class="ibtn glass" type="button" data-sh="share" data-id="${it.id}" aria-label="Share this Short">${icon('share')}</button>
          <a class="ibtn glass" href="${shortUrl(it.id)}" target="_blank" rel="noopener" aria-label="Open on YouTube">${icon('external')}</a>
        </div>
      </div>
    </article>`;
  }
  function shortsNote(html) {
    els.shPager.innerHTML = `<div class="sh-page"><div class="sh-stage blank"><div class="sh-empty">${html}</div></div></div>`;
  }
  async function loadShorts() {
    if (SH.loading || SH.items.length >= SH_MAX) return;
    SH.loading = true;
    if (!SH.items.length) shortsNote('<div class="state"><svg class="ic" aria-hidden="true"><use href="#i-shorts"/></svg><h2>Loading Shorts</h2><p>Finding short videos for you…</p></div>');
    try {
      let added = 0;
      for (let tries = 0; tries < 3 && added < 4; tries++) {
        const q = SH.p % 2 === 0 ? interestQuery() : '';
        const d = await api(`/api/shorts?p=${SH.p}&n=12${q ? `&q=${encodeURIComponent(q)}` : ''}`);
        SH.p++;
        const fresh = (d.items || []).filter((it) => !SH.seen.has(it.id));
        if (!fresh.length) continue;
        fresh.forEach((it) => SH.seen.add(it.id));
        register(fresh);
        if (!SH.items.length) els.shPager.innerHTML = '';
        const start = SH.items.length;
        SH.items.push(...fresh);
        els.shPager.insertAdjacentHTML('beforeend', fresh.map((it, k) => shortPageHTML(it, start + k)).join(''));
        $$('.sh-page', els.shPager).slice(start).forEach((pg) => { watchAvatars(pg); SH.io.observe(pg); });
        added += fresh.length;
      }
      if (!SH.items.length) {
        shortsNote(stateHTML('shorts', 'No Shorts found', 'Try again in a moment.', 'data-shorts-retry'));
      }
    } catch (e) {
      if (!SH.items.length) {
        const info = errInfo(e, "Couldn't load Shorts");
        shortsNote(stateHTML('alert', info.title, info.text, 'data-shorts-retry'));
      } else {
        toast(errInfo(e, "Couldn't load more Shorts").text, 'bad');
      }
    } finally {
      SH.loading = false;
    }
  }
  SH.io = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting && e.intersectionRatio >= 0.6) activateShort(Number(e.target.dataset.i)); });
    }, { root: els.shPager, threshold: [0.6] })
    : { observe() {}, unobserve() {} };

  function activateShort(i) {
    if (state.view !== 'shorts' || Number.isNaN(i)) return;
    if (SH.active === i && (SH.frame || SH.mountT)) return;
    SH.active = i;
    if (SH.items[i]) askRating(SH.items[i].id);
    $$('.sh-page', els.shPager).forEach((pg) => { pg.inert = Number(pg.dataset.i) !== i; });
    unmountShort();
    clearTimeout(SH.mountT);
    SH.mountT = setTimeout(() => mountShort(i), reduce ? 0 : 250); // not while a flick is still moving
    if (i >= SH.items.length - 3) loadShorts();
  }
  function mountShort(i) {
    SH.mountT = 0;
    if (state.view !== 'shorts' || SH.active !== i || !SH.items[i]) return;
    const host = $(`.sh-page[data-i="${i}"] .sh-frame`, els.shPager);
    if (!host) return;
    const f = document.createElement('iframe');
    f.src = shortEmbed(SH.items[i].id);
    f.title = 'Short player';
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    const mine = { frame: f, gotMsg: false, id: SH.items[i].id };
    SH.frame = mine;
    SH.playing = true;
    paintShortState();
    const hello = () => { if (SH.frame === mine && !mine.gotMsg) postTo(mine, { event: 'listening', id: 1, channel: 'widget' }); };
    f.addEventListener('load', () => { hello(); [400, 1200, 2600].forEach((ms) => setTimeout(hello, ms)); });
    host.replaceChildren(f);
  }
  function unmountShort() {
    if (SH.frame) { SH.frame.frame.remove(); SH.frame = null; }
    SH.playing = false;
    paintShortState();
  }
  function paintShortState() {
    $$('.sh-state', els.shPager).forEach((el) => el.classList.remove('on'));
    if (!SH.frame || SH.playing) return;
    const on = $(`.sh-page[data-i="${SH.active}"] .sh-state`, els.shPager);
    if (on) on.classList.add('on');
  }
  function toggleShort() {
    if (!SH.frame) { if (SH.active >= 0) { clearTimeout(SH.mountT); mountShort(SH.active); } return; }
    postTo(SH.frame, { event: 'command', func: SH.playing ? 'pauseVideo' : 'playVideo', args: [] });
    SH.playing = !SH.playing;
    paintShortState();
  }
  function nextShort() {
    const next = $(`.sh-page[data-i="${SH.active + 1}"]`, els.shPager);
    if (next) next.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }
  function enterShorts() {
    if (!SH.items.length) { loadShorts(); return; }
    els.shPager.scrollTop = SH.scrollTop;
    requestAnimationFrame(() => { if (SH.active >= 0) activateShort(SH.active); });
  }
  function leaveShorts() {
    clearTimeout(SH.mountT);
    SH.mountT = 0;
    unmountShort();
  }

  /* ---------- downloads ---------- */
  async function startDownload(item, type, quality) {
    quality = quality || state.prefs[type];
    const dup = state.downloads.find((d) => d.vid === item.id && d.type === type && d.quality === quality && isActive(d));
    if (dup) { toast('Already downloading this one.', 'info', { label: 'View', fn: () => goView('downloads') }); return; }

    let data;
    try {
      data = await api('/api/download', { method: 'POST', body: { id: item.id, type, quality } });
    } catch (e) {
      toast(e instanceof TypeError ? "Can't reach the server. Check your connection." : e.message, 'bad');
      return;
    }

    const entry = {
      jobId: data.jobId, vid: item.id, title: item.title, channel: item.channel,
      type, quality, status: 'queued', stage: 'Queued', percent: 0, speed: '', eta: '',
      filename: null, size: 0, error: null, createdAt: Date.now(), doneAt: 0, saved: false,
    };
    state.downloads.unshift(entry);
    persistDownloads();
    renderDownloads();
    paintDlFor(item.id);
    toast(`Started ${type.toUpperCase()}: ${item.title}`, 'ok', { label: 'View', fn: () => goView('downloads') });
    follow(entry);
  }
  const paintDlFor = (vid) => { if (W && W.item.id === vid) paintDl(); };

  function follow(entry) {
    if (streams.has(entry.jobId)) return;
    const es = new EventSource(`/api/jobs/${entry.jobId}/events`);
    streams.set(entry.jobId, es);
    es.onmessage = (ev) => {
      let j;
      try { j = JSON.parse(ev.data); } catch { return; }
      apply(entry, j);
      if (j.status === 'done' || j.status === 'error') { es.close(); streams.delete(entry.jobId); }
    };
    es.onerror = async () => {
      if (es.readyState !== EventSource.CLOSED) return; // browser is retrying
      streams.delete(entry.jobId);
      try {
        const r = await fetch(`/api/jobs/${entry.jobId}`);
        if (r.ok) { const j = await r.json(); apply(entry, j); if (isActive(j)) follow(entry); return; }
      } catch { /* offline */ }
      if (isActive(entry)) apply(entry, { status: 'error', stage: 'Failed', error: 'This download expired. Start it again.' });
    };
  }

  function apply(entry, j) {
    const changed = entry.status !== j.status || entry.stage !== j.stage;
    const wasDone = entry.status === 'done';
    Object.assign(entry, {
      status: j.status, stage: j.stage, percent: j.percent ?? entry.percent, speed: j.speed || '', eta: j.eta || '',
      filename: j.filename || entry.filename, size: j.size || entry.size, error: j.error || null,
    });

    if (j.status === 'error' && j.error === 'Cancelled.') {
      removeEntry(entry.jobId);
      toast('Download cancelled.', 'info');
      return;
    }
    if (j.status === 'done' && !wasDone) {
      entry.doneAt = Date.now();
      persistDownloads();
      toast(`Ready: ${entry.title}`, 'ok');
      if (!entry.saved) { entry.saved = true; triggerSave(entry); persistDownloads(); }
    }
    if (j.status === 'error') {
      persistDownloads();
      toast(entry.error || 'Download failed.', 'bad');
    }
    if (changed) renderDownloads(); else paintProgress(entry);
    paintDlFor(entry.vid);
  }

  function triggerSave(entry) {
    const a = document.createElement('a');
    a.href = `/api/files/${entry.jobId}`;
    a.download = entry.filename || '';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function saveAgain(entry) {
    try {
      const r = await fetch(`/api/files/${entry.jobId}`, { method: 'HEAD' });
      if (!r.ok) throw new Error('gone');
      triggerSave(entry);
    } catch {
      entry.status = 'error';
      entry.error = `Expired after ${state.ttlMin} min on the server. Retry to download it again.`;
      persistDownloads();
      renderDownloads();
      paintDlFor(entry.vid);
      toast('That file expired. Retry to download it again.', 'bad');
    }
  }

  function removeEntry(jobId) {
    const es = streams.get(jobId);
    if (es) { es.close(); streams.delete(jobId); }
    const e = state.downloads.find((d) => d.jobId === jobId);
    state.downloads = state.downloads.filter((d) => d.jobId !== jobId);
    persistDownloads();
    renderDownloads();
    if (e) paintDlFor(e.vid);
  }

  // Short enough to fit a phone-width row: "70% · 3.2MiB/s · 00:12 left"
  const statusText = (d) => {
    if (d.status === 'downloading') {
      return [`${Math.round(d.percent)}%`, d.speed, d.eta ? `${d.eta} left` : ''].filter(Boolean).join(' · ');
    }
    return d.stage || 'Working';
  };

  function dlRowHTML(d) {
    const active = isActive(d);
    const fmt = `${d.type.toUpperCase()} ${qLabel(d.type, d.quality)}`;
    let side; let status;
    if (active) {
      side = `<button class="ibtn" type="button" data-act="cancel" aria-label="Cancel download">${icon('x')}</button>`;
      status = `<span>${esc(statusText(d))}</span>`;
    } else if (d.status === 'done') {
      side = `<button class="ibtn primary" type="button" data-act="save" aria-label="Save file">${icon('download')}</button>`
        + `<button class="ibtn" type="button" data-act="remove" aria-label="Remove from list">${icon('trash')}</button>`;
      status = `${icon('check', 'sm')}<span><strong>Ready</strong> · ${fmtSize(d.size)} · <span class="nw">${esc(fmt)}</span></span>`;
    } else {
      side = `<button class="ibtn primary" type="button" data-act="retry" aria-label="Try again">${icon('retry')}</button>`
        + `<button class="ibtn" type="button" data-act="remove" aria-label="Remove from list">${icon('trash')}</button>`;
      status = `${icon('alert', 'sm')}<span>${esc(d.error || 'Download failed.')}</span>`;
    }
    return `<li class="dl" data-job="${d.jobId}" data-status="${d.status}">
      <button class="dl-thumb" type="button" data-open="${d.vid}" aria-label="Watch ${esc(d.title)}"><img src="${esc(thumbOf(d.vid))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>
      <div class="dl-body"><p class="dl-title">${esc(d.title)}</p><p class="dl-status">${status}</p>${active ? `<div class="bar" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(d.percent)}"><i style="--p:${d.percent}"></i></div>` : ''}</div>
      <div class="dl-side">${side}</div>
    </li>`;
  }

  function renderDownloads() {
    const has = state.downloads.length > 0;
    els.dlEmpty.hidden = has;
    els.dlHead.hidden = !has;
    els.dlListWrap.hidden = !has;
    els.dlList.innerHTML = state.downloads.map(dlRowHTML).join('');
    const n = state.downloads.filter(isActive).length;
    els.badge.hidden = n === 0;
    els.badge.textContent = n;
  }

  function paintProgress(d) {
    const row = $(`.dl[data-job="${d.jobId}"]`, els.dlList);
    if (!row) return;
    const st = $('.dl-status span', row);
    const bar = $('.bar', row);
    if (st) st.textContent = statusText(d);
    if (bar) {
      bar.setAttribute('aria-valuenow', Math.round(d.percent));
      $('i', bar).style.setProperty('--p', d.percent);
    }
  }

  els.dlList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const row = btn.closest('.dl');
    const d = state.downloads.find((x) => x.jobId === row.dataset.job);
    if (!d) return;
    const act = btn.dataset.act;
    if (act === 'cancel') {
      fetch(`/api/jobs/${d.jobId}`, { method: 'DELETE' }).catch(() => {});
    } else if (act === 'save') {
      saveAgain(d);
    } else if (act === 'remove') {
      removeEntry(d.jobId);
    } else if (act === 'retry') {
      removeEntry(d.jobId);
      startDownload({ id: d.vid, title: d.title, channel: d.channel }, d.type, d.quality);
    }
  });

  $('#clearDone').addEventListener('click', () => {
    state.downloads = state.downloads.filter(isActive);
    persistDownloads();
    renderDownloads();
    if (W) paintDl();
  });

  /* ---------- bottom sheet (format + quality) ---------- */
  let lastFocus = null;
  function openSheet(item) {
    state.sheet = { item: slim(item), type: 'mp3', quality: state.prefs.mp3 };
    lastFocus = document.activeElement;
    paintSheet(true);
    els.scrim.classList.add('open');
    els.sheet.classList.add('open');
    els.sheet.removeAttribute('inert');
    document.body.classList.add('lock');
    setTimeout(() => $('#sheetGo').focus({ preventScroll: true }), 260);
  }
  function closeSheet() {
    if (!state.sheet) return;
    state.sheet = null;
    els.scrim.classList.remove('open');
    els.sheet.classList.remove('open');
    els.sheet.setAttribute('inert', '');
    syncChrome();
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  function paintSheet(full) {
    const { item, type, quality } = state.sheet;
    els.sheet.dataset.type = type;
    if (full) {
      $('#sheetTitle').textContent = item.title;
      $('#sheetMeta').textContent = [item.channel, item.durationText].filter(Boolean).join(' · ');
      $('#sheetThumb').innerHTML = `<img src="${esc(thumbOf(item.id))}" alt="" referrerpolicy="no-referrer">`;
    }
    $$('#seg [role=radio]').forEach((b) => b.setAttribute('aria-checked', b.dataset.type === type));
    const desc = (QUALITY[type].find(([q]) => q === quality) || [])[1] || '';
    $('#hint').textContent = `${desc}. ${HINT[type]}`;
    $('#opts').innerHTML = QUALITY[type].map(([q]) =>
      `<button type="button" role="radio" data-q="${q}" aria-checked="${q === quality}">${qLabel(type, q)}</button>`).join('');
    $('#sheetGo').innerHTML = `${icon('download')}Download ${type.toUpperCase()} · ${qLabel(type, quality)}`;
  }

  $('#seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-type]');
    if (!b || !state.sheet) return;
    state.sheet.type = b.dataset.type;
    state.sheet.quality = state.prefs[b.dataset.type];
    paintSheet(false);
  });
  $('#opts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]');
    if (!b || !state.sheet) return;
    state.sheet.quality = b.dataset.q;
    paintSheet(false);
  });
  $('#sheetGo').addEventListener('click', () => {
    if (!state.sheet) return;
    const { item, type, quality } = state.sheet;
    state.prefs[type] = quality;
    store.set('pw.prefs', state.prefs);
    closeSheet();
    startDownload(item, type, quality);
  });
  $('#sheetX').addEventListener('click', closeSheet);
  els.scrim.addEventListener('click', closeSheet);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (window.__pwBack()) e.preventDefault(); return; }
    if (state.sheet && e.key === 'Tab') {
      const f = $$('button, [href]', els.sheet).filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0]; const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  // drag the handle down to close
  let drag = null;
  els.grab.addEventListener('pointerdown', (e) => {
    drag = { y: e.clientY, dy: 0 };
    els.grab.setPointerCapture(e.pointerId);
    els.sheet.style.transition = 'none';
  });
  els.grab.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.dy = Math.max(0, e.clientY - drag.y);
    els.sheet.style.transform = `translate(-50%, ${drag.dy}px)`;
  });
  const endDrag = () => {
    if (!drag) return;
    const dy = drag.dy;
    drag = null;
    els.sheet.style.transition = '';
    els.sheet.style.transform = '';
    if (dy > 100) closeSheet();
  };
  els.grab.addEventListener('pointerup', endDrag);
  els.grab.addEventListener('pointercancel', endDrag);

  /* ---------- taps on rows, chips and buttons that are drawn from JS ---------- */
  document.addEventListener('click', (e) => {
    const t = e.target;
    let el;
    if ((el = t.closest('[data-open]'))) {
      const it = itemById(el.dataset.open);
      openWatch(it || { id: el.dataset.open });
      return;
    }
    if ((el = t.closest('[data-dl]'))) {
      const it = itemById(el.dataset.dl);
      if (it) openSheet(it);
      return;
    }
    if ((el = t.closest('[data-like]'))) { toggleLike(el.dataset.like); return; }
    if ((el = t.closest('[data-send]'))) {
      const it = itemById(el.dataset.send);
      if (window.Social) window.Social.sendVideo(el.dataset.send, it ? it.title : '');
      return;
    }
    if ((el = t.closest('[data-ch]'))) { openChannel(el.dataset.ch, el.dataset.name || ''); return; }
    if ((el = t.closest('[data-sub]'))) { toggleSub(el.dataset.sub, el.dataset.name || ''); return; }
    if ((el = t.closest('[data-cat]'))) { setCat(el.dataset.cat); return; }
    if ((el = t.closest('[data-sq]'))) { runSearch(el.dataset.sq); return; }
    if ((el = t.closest('[data-rm]'))) { removeRecent(el.dataset.rm); return; }
    if (t.closest('[data-feed-more]')) { loadFeed(state.cat, true); return; }
    if (t.closest('[data-feed-retry]')) { loadFeed(state.cat); return; }
    if (t.closest('[data-search-more]')) { runSearch(state.search.q, true); return; }
    if (t.closest('[data-search-retry]')) { runSearch(state.search.q || els.q.value); return; }
    if (t.closest('[data-ch-retry]')) { if (chState) openChannel(chState.id, chState.name); return; }
    if (t.closest('[data-subs-retry]')) { loadSubs(); return; }
    if (t.closest('[data-next-retry]')) { if (W) loadNext(W.token); return; }
    if (t.closest('[data-shorts-retry]')) { loadShorts(); return; }
    if ((el = t.closest('[data-go]'))) { goView(el.dataset.go); return; }
    if ((el = t.closest('[data-sh]'))) {
      if (el.dataset.sh === 'tap') toggleShort();
      else if (el.dataset.sh === 'share') { const it = itemById(el.dataset.id); if (it) shareLink(it.title, shortUrl(it.id)); }
      return;
    }
    if ((el = t.closest('[data-sign]'))) {
      const act = el.dataset.sign;
      if (act === 'in') startSignin();
      else if (act === 'out') signOut();
      else if (act === 'help') { state.signin.stage = 'help'; renderYou(); }
      else if (act === 'cancel') resetSignin();
      else if (act === 'copy') copyText(state.signin.code).then((ok) => toast(ok ? 'Code copied.' : 'Could not copy. Press and hold the code to copy it.', ok ? 'ok' : 'bad'));
    }
  });
  document.addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);

  // Used by the Android app's back button (and Esc): returns true when the page handled it.
  const backHooks = [];
  window.__pwBack = () => {
    for (const h of backHooks) if (h()) return true;
    if (state.sheet) { closeSheet(); return true; }
    if (state.search.open) { searchBack(); return true; }
    if (state.watchOpen && !state.mini) { minimizeWatch(); return true; }
    if (state.view === 'channel') { showView(state.channelFrom || 'home'); return true; }
    if (state.view === 'history') { showView('you'); return true; }
    if (state.view === 'shorts') { showView(state.under === 'shorts' ? 'home' : state.under); return true; }
    if (state.view !== 'home') { showView('home'); return true; }
    return false;
  };

  /* ---------- settings: glass, autoplay ---------- */
  const paintGlass = () => els.glassSwitch.setAttribute('aria-checked', String(document.documentElement.dataset.glass === 'on'));
  els.glassSwitch.addEventListener('click', () => {
    const on = document.documentElement.dataset.glass !== 'on';
    document.documentElement.dataset.glass = on ? 'on' : 'off';
    store.set('pw.glass', on);
    paintGlass();
  });

  /* ---------- sign-in and Shorts buttons drawn from JS ---------- */
  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'nameForm') return;
    e.preventDefault();
    const input = $('#nameIn');
    const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { input.focus(); return; }
    state.local = { name };
    store.set('pw.profile', state.local);
    paintMe();
    renderYou();
    toast(`Welcome, ${name}.`, 'ok');
  });

  /* ---------- Android app: let people change the server ---------- */
  if (window.Android && typeof window.Android.openSettings === 'function') {
    els.serverRow.hidden = false;
    els.serverRow.addEventListener('click', () => window.Android.openSettings());
  }

  /* ---------- install prompt + service worker ---------- */
  let deferredInstall = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; els.installRow.hidden = false; });
  els.installRow.addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null;
    els.installRow.hidden = true;
  });
  addEventListener('appinstalled', () => { els.installRow.hidden = true; });
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));

  /* ---------- server health ---------- */
  async function health() {
    try {
      const h = await api('/api/health');
      if (h.ttlMin) state.ttlMin = h.ttlMin;
      const msgs = [];
      if (!h.ytdlp || !h.ytdlp.ok) msgs.push("yt-dlp isn't installed on the server, so the video list, search and downloads won't work. See the README.");
      if (!h.ffmpeg || !h.ffmpeg.ok) msgs.push("ffmpeg isn't installed on the server, so MP3 and MP4 files can't be made. See the README.");
      els.banners.innerHTML = msgs.map((m) => `<div class="banner">${icon('alert')}<p>${m}</p></div>`).join('');
    } catch { /* offline: the lists explain it */ }
  }

  /* ---------- what the Friends screens (social.js) may use ---------- */
  window.PW = {
    api, esc, icon, toast, store, $, $$, reduce, hueOf, firstChar, thumbOf, ID_RE, copyText,
    nativeGoogle: NATIVE_GOOGLE,
    onBack: (fn) => backHooks.push(fn),
    on: (name, fn) => { if (hooks[name]) hooks[name].push(fn); },
    watching: () => (W ? W.item : null),
    setSocialOpen(on) { state.social = !!on; syncChrome(); },
    openVideo(id, title) { state.social = false; syncChrome(); openWatch(itemById(id) || { id, title: title || 'Untitled' }); },
    goHome() { state.social = false; syncChrome(); goView('home'); },
    view: () => state.view,
  };
  document.dispatchEvent(new Event('pw-ready'));

  /* ---------- boot ---------- */
  if (hasSignals()) state.cat = 'foryou';
  renderCats();
  renderDownloads();
  paintMe();
  renderYou();
  paintAutoplay();
  paintGlass();
  paintLikes();
  syncChrome();
  state.downloads.filter(isActive).forEach(follow);
  health();
  loadAccount();
  loadFeed(state.cat);
  const params = new URLSearchParams(location.search);
  const v0 = params.get('v');
  const q0 = params.get('q');
  if (v0 && ID_RE.test(v0)) openWatch({ id: v0 });
  else if (q0) { openSearch(); runSearch(q0); }
})();
