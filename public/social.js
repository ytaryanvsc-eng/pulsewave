(() => {
  'use strict';
  /* Friends: stories, messages and people. Needs the Pulsewave server to have Friends turned on (it is by default). */
  const PW = window.PW;
  if (!PW) return;
  const { esc, icon, toast, $, $$, hueOf, firstChar, thumbOf } = PW;
  const root = $('#social');
  const viewer = $('#storyView');
  const S = { enabled: false, inviteRequired: false, me: null, groups: [], unread: { messages: 0, stories: 0 }, stack: [], afterAuth: null, token: 0, timers: [], authMode: 'login', draft: null };
  const VIDEO_RE = /^[\w-]{11}$/;
  const V = { open: false, gi: 0, si: 0, raf: 0, elapsed: 0, dur: 6000, last: 0, paused: false, loading: false, held: false, suppress: 0, panel: false, delArm: 0, holdT: 0, pressY: 0 };

  /* ---------- small helpers ---------- */
  async function sapi(path, opts) {
    try { return await PW.api('/api/social' + path, opts || {}); }
    catch (e) {
      if (e.status === 401 && e.code === 'SIGNED_OUT' && S.me) signedOut();
      throw e;
    }
  }
  const av = (user, name, cls = '') => `<span class="av ${cls}" style="--h:${hueOf(user)}" aria-hidden="true">${esc(firstChar(name || user))}</span>`;
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  const stamp = (t) => (new Date(t).toDateString() === new Date().toDateString() ? clock.format(t) : day.format(t));
  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
  }
  const later = (fn, ms) => { const t = setTimeout(fn, ms); S.timers.push(t); return t; };
  const stopTimers = () => { S.timers.forEach(clearTimeout); S.timers = []; };
  const errText = (e) => (e instanceof TypeError ? "Can't reach the server. Check your connection." : e.message);
  const previewOf = (m, me) => (m.video ? `${m.from === me ? 'You: ' : ''}Shared a video` : `${m.from === me ? 'You: ' : ''}${m.text}`);

  /* ---------- turning Friends on ---------- */
  async function init() {
    try {
      const c = await (await fetch('/api/social/config')).json();
      S.enabled = !!c.enabled;
      S.inviteRequired = !!c.inviteRequired;
      S.me = c.me || null;
    } catch { return; }
    if (!S.enabled) return;
    document.body.classList.add('social-on');
    $('#msgBtn').hidden = false;
    renderFriends();
    renderTray();
    if (S.me) signedIn();
  }
  function signedIn() {
    renderFriends();
    renderTray();
    loadStories();
    pollUnread();
  }
  function signedOut() {
    S.me = null;
    S.groups = [];
    S.unread = { messages: 0, stories: 0 };
    stopTimers();
    S.stack = [];
    hide();
    closeViewer();
    paintDot();
    renderFriends();
    renderTray();
  }
  function paintDot() { $('#msgDot').hidden = !(S.unread.messages > 0); }
  async function pollUnread() {
    clearTimeout(S.unreadT);
    if (!S.me) return;
    if (!document.hidden) {
      try {
        const u = await sapi('/unread');
        const storiesChanged = u.stories !== S.unread.stories;
        S.unread = u;
        paintDot();
        if (storiesChanged && !V.open) loadStories();
        if ($('#fcMsgs')) renderFriends();
      } catch { /* try again later */ }
    }
    S.unreadT = setTimeout(pollUnread, 30000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me) { pollUnread(); loadStories(); } });

  /* ---------- the "Friends" card on the You tab ---------- */
  function renderFriends() {
    const box = $('#friendsCard');
    if (!S.enabled) { box.hidden = true; return; }
    box.hidden = false;
    if (!S.me) {
      box.innerHTML = `<button class="menu-row" type="button" data-act="auth">${icon('users')}<span class="grow"><b>Friends</b><small>Sign in to post stories and message friends</small></span>${icon('chevron-right', 'sm')}</button>`;
      return;
    }
    const n = S.unread.messages;
    box.innerHTML = `
      <div class="menu-row">${av(S.me.user, S.me.display, 'sm')}<span class="grow"><b>${esc(S.me.display)}</b><small>@${esc(S.me.user)}</small></span></div>
      <button class="menu-row" id="fcMsgs" type="button" data-act="chats">${icon('message')}<span class="grow"><b>Messages</b><small>${n ? `${n} unread` : 'Chat with friends'}</small></span>${icon('chevron-right', 'sm')}</button>
      <button class="menu-row" type="button" data-act="people">${icon('user-plus')}<span class="grow"><b>Find people</b><small>Follow friends to see their stories</small></span>${icon('chevron-right', 'sm')}</button>
      <button class="menu-row" type="button" data-act="compose">${icon('plus')}<span class="grow"><b>New story</b><small>A photo or text that disappears after 24 hours</small></span>${icon('chevron-right', 'sm')}</button>
      <button class="menu-row" type="button" data-act="account">${icon('user')}<span class="grow"><b>Friends account</b><small>Name, log out, delete</small></span>${icon('chevron-right', 'sm')}</button>`;
  }

  /* ---------- stories tray on Home ---------- */
  async function loadStories() {
    if (!S.me) return;
    try {
      S.groups = (await sapi('/stories')).items;
      renderTray();
    } catch { /* the tray keeps what it had */ }
  }
  function renderTray() {
    const box = $('#storyTray');
    if (!S.enabled || !S.me) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    const mineIdx = S.groups.findIndex((g) => g.mine);
    const mine = mineIdx >= 0 ? S.groups[mineIdx] : null;
    const tiles = [`<div class="story-tile">
      <button class="story-open" type="button" ${mine ? `data-act="view" data-gi="${mineIdx}"` : 'data-act="compose"'} aria-label="${mine ? 'View your story' : 'Add to your story'}">
        <span class="ring ${mine ? 'mine' : 'none'}">${av(S.me.user, S.me.display, 'md')}</span><span class="lbl">Your story</span></button>
      <button class="story-add" type="button" data-act="compose" aria-label="Add to your story">${icon('plus', 'sm')}</button></div>`];
    S.groups.forEach((g, i) => {
      if (g.mine) return;
      tiles.push(`<div class="story-tile"><button class="story-open" type="button" data-act="view" data-gi="${i}" aria-label="View ${esc(g.display)}'s story${g.allSeen ? '' : ', new'}">
        <span class="ring ${g.allSeen ? 'seen' : 'new'}">${av(g.user, g.display, 'md')}</span><span class="lbl">${esc(g.display)}</span></button></div>`);
    });
    if (S.groups.filter((g) => !g.mine).length === 0) {
      tiles.push(`<div class="story-tile"><button class="story-open" type="button" data-act="people" aria-label="Find friends"><span class="ring none"><span class="av md plain">${icon('user-plus')}</span></span><span class="lbl">Find friends</span></button></div>`);
    }
    box.innerHTML = tiles.join('');
  }

  /* ---------- the Friends overlay: a stack of screens ---------- */
  function open(screen, arg) {
    if (!S.enabled) return;
    S.stack.push({ screen, arg });
    root.classList.add('open');
    root.inert = false;
    PW.setSocialOpen(true);
    render();
  }
  function hide() {
    stopTimers();
    root.classList.remove('open');
    root.inert = true;
    root.innerHTML = '';
    PW.setSocialOpen(V.open);
  }
  function back() {
    S.stack.pop();
    if (!S.stack.length) { hide(); if (S.me) { loadStories(); pollUnread(); } return; }
    render();
  }
  function render() {
    stopTimers();
    S.token += 1;
    const top = S.stack[S.stack.length - 1];
    if (!top) return;
    (SCREENS[top.screen] || SCREENS.chats)(top.arg, S.token);
    const h = $('.so-title', root);
    if (h) h.focus({ preventScroll: true });
  }
  const alive = (token) => token === S.token && root.classList.contains('open');
  const bar = (title, acts = '') => `<div class="so-bar"><button class="ibtn flat" type="button" data-act="back" aria-label="Back">${icon('arrow-left')}</button><h2 class="so-title" tabindex="-1">${title}</h2><div class="so-acts">${acts}</div></div>`;
  const note = (ic, title, text, btn = '') => `<div class="state">${icon(ic)}<h2>${esc(title)}</h2><p>${esc(text)}</p>${btn}</div>`;

  const SCREENS = {
    /* ----- log in / create account ----- */
    auth(_, token) {
      const signup = S.authMode === 'signup';
      root.innerHTML = `${bar('Friends')}<div class="so-body"><form class="so-form" id="authForm" novalidate>
        <div class="seg" role="radiogroup" aria-label="Account">
          <button type="button" role="radio" data-act="mode" data-mode="login" aria-checked="${!signup}">Log in</button>
          <button type="button" role="radio" data-act="mode" data-mode="signup" aria-checked="${signup}">Create account</button>
        </div>
        <label class="so-label" for="afUser">Username</label>
        <input class="so-input" id="afUser" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="20" required>
        ${signup ? `<label class="so-label" for="afName">Your name</label><input class="so-input" id="afName" name="display" autocomplete="name" maxlength="40" placeholder="How friends see you">` : ''}
        <label class="so-label" for="afPass">Password</label>
        <input class="so-input" id="afPass" name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" maxlength="200" required>
        ${signup && S.inviteRequired ? `<label class="so-label" for="afInv">Invite code</label><input class="so-input" id="afInv" name="invite" autocomplete="off" autocapitalize="none" maxlength="80" required>` : ''}
        <p class="so-err" id="afErr" role="alert" hidden></p>
        <button class="btn primary big" type="submit" id="afGo">${signup ? 'Create account' : 'Log in'}</button>
        <p class="fine">${signup ? 'Use 3 to 20 letters, numbers or underscores for the username, and at least 8 characters for the password. ' : ''}Anyone on this server can find you by username. Messages are not end-to-end encrypted: whoever runs the server can read them.</p>
      </form></div>`;
      if (!alive(token)) return;
    },

    /* ----- list of chats ----- */
    async chats(_, token) {
      root.innerHTML = `${bar('Messages', `<button class="ibtn flat" type="button" data-act="people" aria-label="Find people">${icon('user-plus')}</button>`)}<div class="so-body" id="soList" aria-live="polite"></div>`;
      const load = async () => {
        try {
          const d = await sapi('/chats');
          if (!alive(token)) return;
          const list = $('#soList', root);
          list.innerHTML = d.items.length
            ? `<div class="list">${d.items.map((c) => `<button class="so-row" type="button" data-act="thread" data-user="${esc(c.user)}">${av(c.user, c.display, 'md')}
                <span class="so-text"><b>${esc(c.display)}</b><span class="so-prev${c.unread ? ' strong' : ''}">${esc(previewOf(c.last, S.me.user))}</span></span>
                <span class="so-side"><small>${esc(stamp(c.at))}</small>${c.unread ? `<i class="so-unread" aria-label="${c.unread} unread"></i>` : ''}</span></button>`).join('')}</div>`
            : note('message', 'No messages yet', 'Follow a friend, then send them a message or a video.', '<button class="btn primary" type="button" data-act="people">Find people</button>');
          S.unread.messages = d.items.reduce((a, c) => a + c.unread, 0);
          paintDot();
        } catch (e) { if (alive(token)) $('#soList', root).innerHTML = note('alert', "Couldn't load messages", errText(e), '<button class="btn" type="button" data-act="reload">Try again</button>'); }
        if (alive(token)) later(load, 6000);
      };
      load();
    },

    /* ----- find and follow people ----- */
    async people(_, token) {
      root.innerHTML = `${bar('People')}<div class="so-body"><form class="so-search" id="peopleForm" role="search"><label class="sr" for="pq">Search by username or name</label>
        <input class="so-input" id="pq" type="search" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="30" placeholder="Search by username or name"></form>
        <div id="peopleList" aria-live="polite"></div></div>`;
      const box = $('#peopleList', root);
      const row = (p) => `<div class="so-row static" data-user="${esc(p.user)}">${av(p.user, p.display, 'sm')}
        <span class="so-text"><b>${esc(p.display)}</b><span class="so-prev">@${esc(p.user)}${p.followsYou ? ' · follows you' : ''}</span></span>
        <span class="so-side row">${p.following || p.followsYou ? `<button class="btn" type="button" data-act="thread" data-user="${esc(p.user)}">Message</button>` : ''}
        <button class="btn${p.following ? '' : ' primary'}" type="button" data-act="${p.following ? 'unfollow' : 'follow'}" data-user="${esc(p.user)}">${p.following ? 'Following' : 'Follow'}</button></span></div>`;
      const section = (title, items) => (items.length ? `<h3 class="label">${title}</h3><div class="list">${items.map(row).join('')}</div>` : '');
      const showDefault = async () => {
        try {
          const d = await sapi('/people');
          if (!alive(token) || $('#pq', root).value.trim()) return;
          box.innerHTML = section('Following', d.following) + section('Followers', d.followers.filter((f) => !d.following.some((x) => x.user === f.user)))
            + (d.blocked.length ? `<h3 class="label">Blocked</h3><div class="list">${d.blocked.map((p) => `<div class="so-row static">${av(p.user, p.display, 'sm')}<span class="so-text"><b>${esc(p.display)}</b><span class="so-prev">@${esc(p.user)}</span></span><span class="so-side row"><button class="btn" type="button" data-act="unblock" data-user="${esc(p.user)}">Unblock</button></span></div>`).join('')}</div>` : '');
          if (!box.innerHTML) box.innerHTML = note('users', 'Find your friends', 'Type a username or name above. Ask your friends for their Pulsewave username.');
        } catch (e) { if (alive(token)) box.innerHTML = note('alert', "Couldn't load people", errText(e)); }
      };
      let t = 0;
      $('#pq', root).addEventListener('input', (ev) => {
        clearTimeout(t);
        const q = ev.target.value.trim();
        if (!q) { showDefault(); return; }
        t = setTimeout(async () => {
          try {
            const d = await sapi(`/users?q=${encodeURIComponent(q)}`);
            if (!alive(token) || $('#pq', root).value.trim() !== q) return;
            box.innerHTML = d.items.length ? `<div class="list">${d.items.map(row).join('')}</div>` : note('search', 'No one found', `Nobody on this server matches "${q}".`);
          } catch (e) { if (alive(token)) box.innerHTML = note('alert', "Couldn't search", errText(e)); }
        }, 250);
      });
      showDefault();
    },

    /* ----- one conversation ----- */
    async thread(user, token) {
      const T = { user, display: user, canSend: false, msgs: [], last: 0, rel: null, menu: false, blockArm: 0 };
      S.thread = T;
      root.innerHTML = `<div class="so-bar"><button class="ibtn flat" type="button" data-act="back" aria-label="Back">${icon('arrow-left')}</button>
        <h2 class="so-title who" tabindex="-1">${av(user, user, 'sm')}<span id="thName">@${esc(user)}</span></h2>
        <div class="so-acts"><button class="ibtn flat" type="button" data-act="thmenu" aria-label="More" aria-expanded="false">${icon('ellipsis')}</button></div></div>
        <div class="so-menu glass" id="thMenu" hidden></div>
        <div class="so-msgs" id="thMsgs" aria-live="polite"></div>
        <form class="so-compose" id="msgForm"><label class="sr" for="msgIn">Message</label>
          <textarea id="msgIn" rows="1" maxlength="1000" placeholder="Message" enterkeyhint="send" autocomplete="off"></textarea>
          <button class="ibtn primary" type="submit" aria-label="Send">${icon('send')}</button></form>
        <p class="so-lock" id="thLock" hidden></p>`;
      const list = $('#thMsgs', root);
      const bubble = (m) => {
        const mine = m.from === S.me.user;
        const body = m.video
          ? `<button class="so-video" type="button" data-act="play" data-vid="${esc(m.video.id)}" data-title="${esc(m.video.title)}"><img src="${esc(thumbOf(m.video.id))}" alt="" loading="lazy" referrerpolicy="no-referrer"><span>${esc(m.video.title || 'Video')}</span></button>${m.text ? `<p>${esc(m.text)}</p>` : ''}`
          : `<p>${esc(m.text)}</p>`;
        return `<div class="so-msg ${mine ? 'mine' : 'theirs'}" data-id="${m.id}">${body}<small>${esc(stamp(m.at))}</small></div>`;
      };
      const paintHead = () => {
        const nm = $('#thName', root);
        if (nm) nm.textContent = T.display;
        const lock = $('#thLock', root);
        const form = $('#msgForm', root);
        form.hidden = !T.canSend;
        lock.hidden = T.canSend;
        const blocked = T.rel && T.rel.blocked;
        lock.innerHTML = blocked ? `You blocked @${esc(user)}. Unblock them from People to message again.` : `Follow @${esc(user)} to message them. <button class="btn" type="button" data-act="follow" data-user="${esc(user)}">Follow</button>`;
      };
      const paintMenu = () => {
        const m = $('#thMenu', root);
        m.hidden = !T.menu;
        $('[data-act=thmenu]', root).setAttribute('aria-expanded', String(T.menu));
        const r = T.rel || {};
        m.innerHTML = `<button class="menu-row" type="button" data-act="${r.following ? 'unfollow' : 'follow'}" data-user="${esc(user)}">${icon('user-plus')}<span class="grow"><b>${r.following ? 'Unfollow' : 'Follow'} @${esc(user)}</b></span></button>
          <button class="menu-row danger" type="button" data-act="block" data-user="${esc(user)}">${icon('ban')}<span class="grow"><b>${T.blockArm > Date.now() ? 'Tap again to block' : `Block @${esc(user)}`}</b><small>They can't message you or see your stories</small></span></button>`;
      };
      T.paintMenu = paintMenu;
      T.paintHead = paintHead;
      const append = (msgs) => {
        if (!msgs.length) return;
        const near = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
        list.insertAdjacentHTML('beforeend', msgs.map(bubble).join(''));
        T.last = msgs[msgs.length - 1].id;
        if (near || T.first) list.scrollTop = list.scrollHeight;
      };
      T.append = append;
      const poll = async () => {
        try {
          const d = await sapi(`/chats/${encodeURIComponent(user)}${T.last ? `?after=${T.last}` : ''}`);
          if (!alive(token)) return;
          const firstLoad = !T.loaded;
          T.loaded = true;
          T.rel = d.with;
          T.display = d.with.display;
          T.canSend = d.canSend;
          paintHead();
          if (T.menu) paintMenu();
          T.first = firstLoad;
          if (firstLoad && !d.messages.length) list.innerHTML = '<p class="so-empty">Say hello.</p>';
          else if (d.messages.length) { if (firstLoad) list.innerHTML = ''; append(d.messages); }
          T.first = false;
        } catch (e) {
          if (!alive(token)) return;
          if (e.status === 404) { toast('That person is not on this server any more.', 'bad'); back(); return; }
          if (!T.loaded) list.innerHTML = note('alert', "Couldn't load the chat", errText(e), '<button class="btn" type="button" data-act="reload">Try again</button>');
        }
        if (alive(token)) later(poll, 3000);
      };
      poll();
    },

    /* ----- pick a friend to send a video to ----- */
    async share(video, token) {
      root.innerHTML = `${bar('Send to a friend')}<div class="so-body"><p class="so-send-video">${esc(video.title || 'Video')}</p><div id="shareList" aria-live="polite"></div></div>`;
      const box = $('#shareList', root);
      try {
        const d = await sapi('/people');
        if (!alive(token)) return;
        const seen = new Set();
        const rows = [...d.following, ...d.followers].filter((p) => !seen.has(p.user) && seen.add(p.user));
        box.innerHTML = rows.length
          ? `<div class="list">${rows.map((p) => `<div class="so-row static">${av(p.user, p.display, 'sm')}<span class="so-text"><b>${esc(p.display)}</b><span class="so-prev">@${esc(p.user)}</span></span><span class="so-side row"><button class="btn primary" type="button" data-act="sendto" data-user="${esc(p.user)}">Send</button></span></div>`).join('')}</div>`
          : note('users', 'No friends yet', 'Follow someone first, then you can send them videos.', '<button class="btn primary" type="button" data-act="people">Find people</button>');
      } catch (e) { if (alive(token)) box.innerHTML = note('alert', "Couldn't load friends", errText(e)); }
    },

    /* ----- new story ----- */
    compose(_, token) {
      const D = S.draft = { mode: 'photo', blob: null, url: '', bg: 0, busy: false, music: null };
      const swatches = [0, 1, 2, 3, 4, 5].map((i) => `<button type="button" class="swatch sbg-${i}" role="radio" aria-checked="${i === 0}" data-act="bg" data-bg="${i}" aria-label="Background ${i + 1}"></button>`).join('');
      root.innerHTML = `${bar('New story')}<div class="so-body"><div class="seg" role="radiogroup" aria-label="Story type">
        <button type="button" role="radio" data-act="cmode" data-mode="photo" aria-checked="true">${icon('image', 'sm')}Photo</button>
        <button type="button" role="radio" data-act="cmode" data-mode="text" aria-checked="false">${icon('type', 'sm')}Text</button></div>
        <form class="so-form" id="storyForm" novalidate>
          <div id="cPhoto"><input type="file" id="cFile" accept="image/*" hidden>
            <div class="so-preview" id="cPrev"><button class="btn" type="button" data-act="pick">${icon('image', 'sm')}Choose a photo</button></div>
            <label class="so-label" for="cCap">Caption (optional)</label><input class="so-input" id="cCap" maxlength="120" autocomplete="off"></div>
          <div id="cText" hidden><div class="so-preview sbg-0" id="cBox"><textarea id="cTxt" maxlength="200" rows="4" placeholder="Write something" aria-label="Story text"></textarea></div>
            <div class="swatches" role="radiogroup" aria-label="Background">${swatches}</div></div>
          <div class="so-music"><div id="cMusicChip"></div>
            <button class="btn" type="button" data-act="music-pick" id="cMusicBtn" aria-expanded="false">${icon('music', 'sm')}Add music</button>
            <div id="cMusicPanel" hidden><label class="so-label" for="muQ">Search songs on YouTube</label>
              <input class="so-input" id="muQ" maxlength="80" autocomplete="off" placeholder="Song or artist">
              <div class="list" id="muList"></div>
              <p class="fine">The story links to the song on YouTube. Pulsewave doesn't copy the audio.</p></div></div>
          <p class="so-err" id="cErr" role="alert" hidden></p>
          <button class="btn primary big" type="submit" id="cGo" disabled>Share to your story</button>
          <p class="fine">Stories disappear after 24 hours and can be seen by people who follow you. Photos are resized, and location details are removed.</p>
        </form></div>`;
      renderMusicChip();
      if (!alive(token)) return;
    },

    /* ----- account ----- */
    account(_, token) {
      root.innerHTML = `${bar('Friends account')}<div class="so-body">
        <form class="so-form" id="nameForm2" novalidate><label class="so-label" for="acName">Your name</label>
          <input class="so-input" id="acName" maxlength="40" value="${esc(S.me.display)}" autocomplete="name">
          <button class="btn primary big" type="submit">Save name</button></form>
        <div class="so-form"><p class="label">Username</p><p>@${esc(S.me.user)}</p></div>
        <button class="btn big" type="button" data-act="logout">${icon('log-out', 'sm')}Log out</button>
        <form class="so-form danger" id="delForm" novalidate><h3 class="label">Delete account</h3>
          <p class="fine">Removes your account, stories and messages from this server. This can't be undone.</p>
          <label class="so-label" for="delPw">Password</label><input class="so-input" id="delPw" type="password" autocomplete="current-password" maxlength="200">
          <p class="so-err" id="delErr" role="alert" hidden></p>
          <button class="btn big" type="submit" id="delGo">Delete my account</button></form></div>`;
      if (!alive(token)) return;
    },
  };

  /* ---------- form submits ---------- */
  const fieldErr = (id, msg) => { const el = $(id, root); if (!el) return; el.hidden = !msg; el.textContent = msg || ''; };
  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'authForm') {
      const signup = S.authMode === 'signup';
      const body = { username: f.username.value.trim(), password: f.password.value };
      if (signup) { body.display = f.display.value; if (f.invite) body.invite = f.invite.value; }
      if (!body.username || !body.password) { fieldErr('#afErr', 'Enter a username and password.'); return; }
      const go = $('#afGo', root);
      go.disabled = true;
      fieldErr('#afErr', '');
      try {
        const d = await PW.api(`/api/social/${signup ? 'signup' : 'login'}`, { method: 'POST', body });
        S.me = d.me;
        const cb = S.afterAuth;
        S.afterAuth = null;
        S.stack.pop();
        signedIn();
        toast(`Welcome, ${S.me.display}.`, 'ok');
        if (cb) cb(); else if (!S.stack.length) hide(); else render();
      } catch (err) { go.disabled = false; fieldErr('#afErr', errText(err)); }
    } else if (f.id === 'msgForm') {
      const ta = $('#msgIn', root);
      const text = ta.value.trim();
      const T = S.thread;
      if (!text || !T) return;
      ta.value = '';
      ta.style.height = '';
      try {
        const m = await sapi(`/chats/${encodeURIComponent(T.user)}`, { method: 'POST', body: { text } });
        if (T === S.thread && root.classList.contains('open')) {
          const list = $('#thMsgs', root);
          const empty = $('.so-empty', list);
          if (empty) empty.remove();
          T.first = true;
          T.append([m]);
          T.first = false;
        }
      } catch (err) { ta.value = text; toast(errText(err), 'bad'); }
    } else if (f.id === 'storyForm') {
      postStory();
    } else if (f.id === 'nameForm2') {
      try {
        const d = await sapi('/profile', { method: 'POST', body: { display: $('#acName', root).value } });
        S.me = d.me;
        renderFriends();
        renderTray();
        toast('Name saved.', 'ok');
      } catch (err) { toast(errText(err), 'bad'); }
    } else if (f.id === 'delForm') {
      const pw = $('#delPw', root).value;
      if (!pw) { fieldErr('#delErr', 'Enter your password to confirm.'); return; }
      try {
        await sapi('/delete', { method: 'POST', body: { password: pw } });
        toast('Your Friends account was deleted.', 'ok');
        signedOut();
      } catch (err) { fieldErr('#delErr', errText(err)); }
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.target.id === 'msgIn' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#msgForm', root).requestSubmit(); }
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'msgIn') { e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`; }
    if (e.target.id === 'cTxt') $('#cGo', root).disabled = !e.target.value.trim();
    if (e.target.id === 'muQ') searchMusic(e.target.value);
  });

  /* ---------- new story: photo or text ---------- */
  async function prepPhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('unreadable')); i.src = url; });
      const k = Math.min(1, 1080 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      for (const q of [0.82, 0.65, 0.5]) {
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
        if (blob && blob.size <= 2.8 * 1024 * 1024) return blob;
      }
      throw new Error('too big');
    } finally { URL.revokeObjectURL(url); }
  }
  /* ---------- music for a story: a YouTube search, the story links to the song ---------- */
  const musicLabel = (m) => `${m.title}${m.artist ? ' · ' + m.artist : ''}`;
  const musicQuery = (m) => (m ? `&music=${encodeURIComponent(m.id)}&musicTitle=${encodeURIComponent(m.title)}&musicArtist=${encodeURIComponent(m.artist || '')}` : '');
  function renderMusicChip() {
    const box = $('#cMusicChip', root);
    const D = S.draft;
    if (!box || !D) return;
    box.innerHTML = D.music
      ? `<div class="so-music-chip">${icon('music', 'sm')}<span>${esc(musicLabel(D.music))}</span><button class="ibtn flat" type="button" data-act="music-clear" aria-label="Remove music">${icon('x', 'sm')}</button></div>`
      : '';
  }
  let musicT = 0;
  let musicTok = 0;
  function searchMusic(text) {
    clearTimeout(musicT);
    const list = $('#muList', root);
    const q = text.trim();
    if (!list) return;
    if (q.length < 2) { list.innerHTML = ''; return; }
    const tok = ++musicTok;
    musicT = setTimeout(async () => {
      list.innerHTML = '<p class="so-empty">Searching…</p>';
      try {
        const d = await PW.api(`/api/search?q=${encodeURIComponent(q)}`);
        if (tok !== musicTok) return;
        const items = (d.items || []).filter((v) => VIDEO_RE.test(String(v.id || ''))).slice(0, 12);
        list.innerHTML = items.length
          ? items.map((v) => `<button class="so-row" type="button" data-act="music-choose" data-id="${esc(v.id)}" data-title="${esc(v.title || 'Song')}" data-artist="${esc(v.channel || '')}"><span class="so-text"><b>${esc(v.title || 'Untitled')}</b><span class="so-prev">${esc(v.channel || '')}</span></span></button>`).join('')
          : '<p class="so-empty">No songs found. Try other words.</p>';
      } catch (e) {
        if (tok === musicTok) list.innerHTML = `<p class="so-empty">${esc(errText(e))}</p>`;
      }
    }, 400);
  }

  /* ---------- a video or Short shared to a story ---------- */
  const videoCard = (st) => `<button class="sv-video" type="button" data-act="sv-play" data-vid="${esc(st.video.id)}" data-title="${esc(st.video.title)}"><img src="${esc(thumbOf(st.video.id))}" alt="" loading="lazy" referrerpolicy="no-referrer"><span class="sv-video-title">${esc(st.video.title)}</span><span class="sv-video-go">${icon('play', 'sm')}Watch in Pulsewave</span></button>`;
  const musicLine = (m) => `<a class="sv-music" href="https://www.youtube.com/watch?v=${encodeURIComponent(m.id)}" target="_blank" rel="noopener">${icon('music', 'sm')}<span>${esc(musicLabel(m))}</span></a>`;

  async function postStory() {
    const D = S.draft;
    if (!D || D.busy) return;
    const go = $('#cGo', root);
    D.busy = true;
    go.disabled = true;
    fieldErr('#cErr', '');
    try {
      if (D.mode === 'photo') {
        if (!D.blob) throw new Error('Choose a photo first.');
        const r = await fetch(`/api/social/stories?caption=${encodeURIComponent($('#cCap', root).value.trim())}${musicQuery(D.music)}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'X-Pulsewave': '1' }, body: D.blob });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(data.error || 'Could not post your story.'), { status: r.status, code: data.code });
      } else {
        await sapi('/stories', { method: 'POST', body: { text: $('#cTxt', root).value, bg: D.bg, music: D.music || undefined } });
      }
      if (D.url) URL.revokeObjectURL(D.url);
      S.draft = null;
      toast('Added to your story.', 'ok');
      back();
      loadStories();
    } catch (e) {
      D.busy = false;
      go.disabled = false;
      fieldErr('#cErr', errText(e));
    }
  }
  root.addEventListener('change', async (e) => {
    if (e.target.id !== 'cFile') return;
    const file = e.target.files && e.target.files[0];
    const D = S.draft;
    if (!file || !D) return;
    try {
      const blob = await prepPhoto(file);
      if (D.url) URL.revokeObjectURL(D.url);
      D.blob = blob;
      D.url = URL.createObjectURL(blob);
      $('#cPrev', root).innerHTML = `<img src="${esc(D.url)}" alt="Your photo"><button class="btn" type="button" data-act="pick">Change photo</button>`;
      $('#cGo', root).disabled = false;
      fieldErr('#cErr', '');
    } catch { fieldErr('#cErr', "That photo can't be read. Try a JPEG or PNG."); }
    e.target.value = '';
  });

  /* ---------- the story viewer ---------- */
  const firstUnseen = (g) => { if (g.mine) return 0; const i = g.stories.findIndex((s) => !s.seen); return i < 0 ? 0 : i; };
  function openViewer(gi) {
    if (!S.groups[gi]) return;
    V.open = true;
    V.gi = gi;
    V.si = firstUnseen(S.groups[gi]);
    viewer.hidden = false;
    viewer.inert = false;
    PW.setSocialOpen(true);
    showStory();
  }
  function closeViewer() {
    if (!V.open) return;
    V.open = false;
    V.panel = false;
    cancelAnimationFrame(V.raf);
    viewer.hidden = true;
    viewer.inert = true;
    viewer.innerHTML = '';
    PW.setSocialOpen(S.stack.length > 0);
    renderTray();
    loadStories();
    pollUnread();
  }
  function showStory() {
    cancelAnimationFrame(V.raf);
    const g = S.groups[V.gi];
    const st = g && g.stories[V.si];
    if (!st) { closeViewer(); return; }
    V.panel = false;
    V.delArm = 0;
    if (!g.mine && !st.seen) {
      st.seen = true;
      g.allSeen = g.stories.every((s) => s.seen);
      sapi(`/stories/${st.id}/seen`, { method: 'POST' }).catch(() => {});
    }
    const foot = g.mine
      ? `<button class="sv-pill" type="button" data-act="sv-seen">${icon('eye', 'sm')}<span>${st.views || 0}</span>${icon('heart', 'sm')}<span>${st.likes || 0}</span></button>
         <button class="sv-btn" type="button" data-act="sv-add" aria-label="Add to your story">${icon('plus')}</button>
         <button class="sv-btn" type="button" data-act="sv-del" aria-label="Delete this story">${icon('trash')}</button>`
      : `<button class="sv-btn like${st.liked ? ' on' : ''}" type="button" data-act="sv-like" aria-pressed="${st.liked}" aria-label="Like this story">${icon('heart')}</button>`;
    viewer.innerHTML = `
      <div class="sv-bars" aria-hidden="true">${g.stories.map((_, i) => `<span class="sv-bar"><i style="transform:scaleX(${i < V.si ? 1 : 0})"></i></span>`).join('')}</div>
      <div class="sv-head">${av(g.user, g.display, 'sm')}<div class="sv-who"><b>${esc(g.mine ? 'Your story' : g.display)}</b><small>${esc(ago(st.at))}</small></div>
        <button class="sv-btn" type="button" data-act="sv-close" aria-label="Close story">${icon('x')}</button></div>
      <div class="sv-stage" id="svStage">
        ${st.type === 'photo' ? `<img class="sv-img" id="svImg" src="${esc(st.src)}" alt="${st.caption ? `Story photo: ${esc(st.caption)}` : 'Story photo'}">` : st.type === 'video' ? videoCard(st) : `<div class="sv-text sbg-${st.bg}"><p>${esc(st.text)}</p></div>`}
        <button class="sv-zone prev" type="button" data-act="sv-prev" aria-label="Previous"></button>
        <button class="sv-zone next" type="button" data-act="sv-next" aria-label="Next"></button>
      </div>
      ${st.caption ? `<p class="sv-caption">${esc(st.caption)}</p>` : ''}
      ${st.music ? musicLine(st.music) : ''}<div class="sv-foot">${foot}</div><div class="sv-panel glass" id="svPanel" hidden></div>`;
    V.elapsed = 0;
    V.paused = false;
    V.dur = st.type === 'photo' ? 6000 : st.type === 'video' ? 12000 : 5000;
    V.loading = st.type === 'photo';
    const img = $('#svImg', viewer);
    if (img) {
      const ready = () => { V.loading = false; };
      if (img.complete && img.naturalWidth) ready();
      else { img.addEventListener('load', ready, { once: true }); img.addEventListener('error', () => { V.loading = false; V.dur = 2500; }, { once: true }); }
    }
    V.last = performance.now();
    tick();
    const close = $('[data-act=sv-close]', viewer);
    if (close) close.focus({ preventScroll: true });
  }
  function tick() {
    V.raf = requestAnimationFrame((now) => {
      if (!V.open) return;
      if (!V.paused && !V.loading && !V.panel) V.elapsed += Math.min(now - V.last, 100);
      V.last = now;
      const p = Math.min(1, V.elapsed / V.dur);
      const bar = $(`.sv-bar:nth-child(${V.si + 1}) i`, viewer);
      if (bar) bar.style.transform = `scaleX(${p})`;
      if (p >= 1) { nextStory(); return; }
      tick();
    });
  }
  function nextStory() {
    const g = S.groups[V.gi];
    if (V.si + 1 < g.stories.length) { V.si += 1; showStory(); return; }
    if (V.gi + 1 < S.groups.length) { V.gi += 1; V.si = firstUnseen(S.groups[V.gi]); showStory(); return; }
    closeViewer();
  }
  function prevStory() {
    if (V.si > 0) V.si -= 1;
    else if (V.gi > 0) { V.gi -= 1; V.si = 0; }
    showStory();
  }
  viewer.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.sv-stage')) return;
    V.pressY = e.clientY;
    clearTimeout(V.holdT);
    V.holdT = setTimeout(() => { V.paused = true; V.held = true; viewer.classList.add('held'); }, 220);
  });
  const release = (e) => {
    clearTimeout(V.holdT);
    if (!V.held && !(e && e.type === 'pointerup' && e.clientY - V.pressY > 90)) return;
    const swipe = e && e.type === 'pointerup' && e.clientY - V.pressY > 90;
    V.held = false;
    V.paused = false;
    viewer.classList.remove('held');
    V.suppress = Date.now() + 350;
    if (swipe) closeViewer();
  };
  viewer.addEventListener('pointerup', (e) => {
    if (!e.target.closest('.sv-stage') && !V.held) return;
    const swipe = e.clientY - V.pressY > 90;
    if (swipe) V.suppress = Date.now() + 350;
    release(e);
  });
  viewer.addEventListener('pointercancel', () => release(null));

  async function openPanel() {
    const g = S.groups[V.gi];
    const st = g.stories[V.si];
    const panel = $('#svPanel', viewer);
    V.panel = true;
    panel.hidden = false;
    panel.innerHTML = '<p class="so-empty">Loading…</p>';
    try {
      const d = await sapi(`/stories/${st.id}/viewers`);
      if (!V.panel) return;
      panel.innerHTML = `<div class="sv-panel-head"><h3>Seen by ${d.views}</h3><button class="sv-btn" type="button" data-act="sv-panel-close" aria-label="Close list">${icon('x')}</button></div>
        ${d.items.length ? `<ul>${d.items.map((p) => `<li>${av(p.user, p.display, 'sm')}<span>${esc(p.display)}</span>${p.liked ? `<span class="sv-liked" aria-label="Liked">${icon('heart', 'sm')}</span>` : ''}</li>`).join('')}</ul>` : '<p class="so-empty">No views yet.</p>'}`;
    } catch (e) { panel.innerHTML = `<p class="so-empty">${esc(errText(e))}</p>`; }
  }

  /* ---------- every tap on the Friends screens ---------- */
  async function act(el) {
    const a = el.dataset.act;
    const user = el.dataset.user;
    switch (a) {
      case 'back': back(); break;
      case 'auth': S.authMode = 'login'; open('auth'); break;
      case 'mode': S.authMode = el.dataset.mode; render(); break;
      case 'chats': open('chats'); break;
      case 'people': open('people'); break;
      case 'compose': if (V.open) closeViewer(); open('compose'); break;
      case 'account': open('account'); break;
      case 'reload': render(); break;
      case 'thread': open('thread', user); break;
      case 'thmenu': { const T = S.thread; if (T) { T.menu = !T.menu; T.paintMenu(); } break; }
      case 'play': PW.openVideo(el.dataset.vid, el.dataset.title); hide(); S.stack = []; break;
      case 'follow': case 'unfollow': case 'unblock': {
        try {
          await sapi(`/${a}/${encodeURIComponent(user)}`, { method: 'POST' });
          if (S.stack.length && S.stack[S.stack.length - 1].screen === 'thread') { S.thread.loaded = false; S.thread.menu = false; render(); }
          else render();
          loadStories();
        } catch (e) { toast(errText(e), 'bad'); }
        break;
      }
      case 'block': {
        const T = S.thread;
        if (T && T.blockArm < Date.now()) { T.blockArm = Date.now() + 4000; T.paintMenu(); later(() => T.paintMenu && T.menu && T.paintMenu(), 4100); break; }
        try {
          await sapi(`/block/${encodeURIComponent(user)}`, { method: 'POST' });
          toast(`Blocked @${user}.`, 'ok');
          S.stack.pop();
          loadStories();
          if (!S.stack.length) hide(); else render();
        } catch (e) { toast(errText(e), 'bad'); }
        break;
      }
      case 'sendto': {
        const v = S.stack[S.stack.length - 1].arg;
        el.disabled = true;
        try {
          await sapi(`/chats/${encodeURIComponent(user)}`, { method: 'POST', body: { video: { id: v.id, title: v.title } } });
          toast(`Sent to @${user}.`, 'ok');
          back();
        } catch (e) { el.disabled = false; toast(e.code === 'FOLLOW' ? `Follow @${user} first.` : errText(e), 'bad'); }
        break;
      }
      case 'logout':
        try { await sapi('/logout', { method: 'POST' }); } catch { /* signed out here anyway */ }
        signedOut();
        toast('Logged out of Friends.', 'ok');
        break;
      case 'pick': $('#cFile', root).click(); break;
      case 'cmode': {
        const D = S.draft;
        if (!D) break;
        D.mode = el.dataset.mode;
        $$('[data-act=cmode]', root).forEach((b) => b.setAttribute('aria-checked', String(b === el)));
        $('#cPhoto', root).hidden = D.mode !== 'photo';
        $('#cText', root).hidden = D.mode !== 'text';
        $('#cGo', root).disabled = D.mode === 'photo' ? !D.blob : !$('#cTxt', root).value.trim();
        break;
      }
      case 'music-pick': {
        const p = $('#cMusicPanel', root);
        const opening = p.hidden;
        p.hidden = !opening;
        el.setAttribute('aria-expanded', String(opening));
        if (opening) $('#muQ', root).focus({ preventScroll: true });
        break;
      }
      case 'music-choose': {
        const D = S.draft;
        if (!D) break;
        D.music = { id: el.dataset.id, title: el.dataset.title, artist: el.dataset.artist || '' };
        renderMusicChip();
        $('#cMusicPanel', root).hidden = true;
        $('#cMusicBtn', root).setAttribute('aria-expanded', 'false');
        break;
      }
      case 'music-clear': {
        if (S.draft) S.draft.music = null;
        renderMusicChip();
        break;
      }
      case 'bg': {
        const D = S.draft;
        if (!D) break;
        D.bg = Number(el.dataset.bg);
        $$('.swatch', root).forEach((b) => b.setAttribute('aria-checked', String(b === el)));
        $('#cBox', root).className = `so-preview sbg-${D.bg}`;
        break;
      }
      case 'view': openViewer(Number(el.dataset.gi)); break;
      case 'sv-close': closeViewer(); break;
      case 'sv-play': closeViewer(); PW.openVideo(el.dataset.vid, el.dataset.title); break;
      case 'sv-next': if (Date.now() > V.suppress) nextStory(); break;
      case 'sv-prev': if (Date.now() > V.suppress) prevStory(); break;
      case 'sv-add': closeViewer(); open('compose'); break;
      case 'sv-seen': openPanel(); break;
      case 'sv-panel-close': V.panel = false; $('#svPanel', viewer).hidden = true; break;
      case 'sv-like': {
        const st = S.groups[V.gi].stories[V.si];
        st.liked = !st.liked;
        el.classList.toggle('on', st.liked);
        el.setAttribute('aria-pressed', String(st.liked));
        sapi(`/stories/${st.id}/${st.liked ? 'like' : 'unlike'}`, { method: 'POST' }).catch((e) => {
          st.liked = !st.liked;
          el.classList.toggle('on', st.liked);
          el.setAttribute('aria-pressed', String(st.liked));
          if (e.code !== 'GONE') toast(errText(e), 'bad');
        });
        break;
      }
      case 'sv-del': {
        if (V.delArm < Date.now()) {
          V.delArm = Date.now() + 3000;
          el.classList.add('armed');
          el.setAttribute('aria-label', 'Tap again to delete this story');
          toast('Tap the bin again to delete this story.', 'info');
          break;
        }
        const g = S.groups[V.gi];
        const st = g.stories[V.si];
        try {
          await sapi(`/stories/${st.id}/delete`, { method: 'POST' });
          g.stories.splice(V.si, 1);
          if (!g.stories.length) { S.groups.splice(V.gi, 1); closeViewer(); break; }
          if (V.si >= g.stories.length) V.si = g.stories.length - 1;
          showStory();
        } catch (e) { toast(errText(e), 'bad'); }
        break;
      }
      default: break;
    }
  }
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    if (!(root.contains(el) || viewer.contains(el) || $('#friendsCard').contains(el) || $('#storyTray').contains(el))) return;
    act(el);
  });

  /* ---------- hooks from the rest of the app ---------- */
  $('#msgBtn').addEventListener('click', () => {
    if (!S.enabled) return;
    if (S.me) open('chats');
    else { S.authMode = 'login'; S.afterAuth = () => open('chats'); open('auth'); }
  });
  PW.onBack(() => {
    if (V.open) { if (V.panel) { V.panel = false; $('#svPanel', viewer).hidden = true; } else closeViewer(); return true; }
    if (S.stack.length) {
      const top = S.stack[S.stack.length - 1];
      if (top.screen === 'auth') S.afterAuth = null;
      back();
      return true;
    }
    return false;
  });
  const sendVideo = (id, title) => {
    if (!S.enabled) { toast('Friends is not available on this server.', 'bad'); return; }
    const v = { id, title: title || '' };
    if (S.me) open('share', v);
    else { S.authMode = 'login'; S.afterAuth = () => open('share', v); open('auth'); }
  };
    // share a video or Short to your story (asks you to sign in first)
  function storyVideo(id, title, channel) {
    if (!S.enabled) { toast('Friends is turned off on this server.', 'info'); return; }
    const share = async () => {
      try {
        await sapi('/stories', { method: 'POST', body: { type: 'video', video: { id, title, channel }, caption: '' } });
        toast('Added to your story.', 'ok');
        loadStories();
      } catch (e) { toast(errText(e), 'bad'); }
    };
    if (S.me) { share(); return; }
    S.authMode = 'login';
    S.afterAuth = share;
    open('auth');
  }
  window.Social = { sendVideo, storyVideo };

  init();
})();
