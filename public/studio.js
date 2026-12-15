(() => {
  'use strict';
  /* The Create studio (upload a video to the person's YouTube channel, with growth checks), subscriber counts,
     comments under a video, and About. Needs the Android app for anything that talks to YouTube. */
  const PW = window.PW;
  if (!PW) return;
  const { esc, icon, toast, $, store, hueOf, firstChar } = PW;
  const NATIVE = !!PW.nativeGoogle;
  const root = $('#studio');
  const S = { stack: [], busy: false, prog: null, draft: null, ideaTimer: 0, ideaTok: 0, counting: false };
  const C = { id: '', items: [], busy: false };

  const native = (fn, ...args) => {
    try { window.Android[fn](...args); return true; } catch { return false; }
  };
  const signedIn = () => !!store.get('pw.gauth', null);
  const CATS = [['22', 'People & Blogs'], ['24', 'Entertainment'], ['23', 'Comedy'], ['20', 'Gaming'], ['10', 'Music'], ['1', 'Film & Animation'],
    ['17', 'Sports'], ['27', 'Education'], ['26', 'Howto & Style'], ['28', 'Science & Technology'], ['15', 'Pets & Animals'], ['19', 'Travel & Events']];
  const VIS = [['private', 'Private'], ['unlisted', 'Unlisted'], ['public', 'Public']];
  const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
  const dateText = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');

  /* ---------- overlay: a stack of screens, like Friends ---------- */
  function open(screen) {
    S.stack.push(screen);
    root.classList.add('open');
    root.inert = false;
    PW.setSocialOpen(true);
    render();
  }
  function hide() {
    root.classList.remove('open');
    root.inert = true;
    root.innerHTML = '';
    PW.setSocialOpen(false);
  }
  function back() {
    S.stack.pop();
    if (!S.stack.length) { hide(); return; }
    render();
  }
  function render() {
    const top = S.stack[S.stack.length - 1];
    if (!top) return;
    ({ create: renderCreate, subs: renderSubs, about: renderAbout })[top]();
    const h = $('.so-title', root);
    if (h) h.focus({ preventScroll: true });
  }
  PW.onBack(() => {
    if (!root.classList.contains('open')) return false;
    back();
    return true;
  });
  const bar = (title) => `<div class="so-bar"><button class="ibtn flat" type="button" data-st="back" aria-label="Back">${icon('arrow-left')}</button><h2 class="so-title" tabindex="-1">${esc(title)}</h2></div>`;

  /* ---------- Create: the draft is kept while you move between screens ---------- */
  const draft = () => S.draft || (S.draft = { title: '', desc: '', tags: '', privacy: 'private', category: '22', kids: false, ideas: [] });
  const tagList = (D) => D.tags.split(',').map((x) => x.trim()).filter(Boolean);

  function checks(D) {
    const out = [];
    const t = D.title.trim();
    const d = D.desc.trim();
    const tags = tagList(D);
    const tagChars = tags.reduce((n, x) => n + x.length + 1, 0);
    const hashes = ((`${t} ${d}`).match(/#[\p{L}\p{N}_]+/gu) || []).length;
    const letters = t.replace(/[^A-Za-z]/g, '');
    if (!t) out.push(['warn', 'Add a title. It is the first thing viewers and search read.']);
    else if (t.length < 30) out.push(['warn', `The title is short (${t.length} characters). 30 to 70 characters says more about the video.`]);
    else if (t.length > 70) out.push(['warn', 'Titles over 70 characters get cut off in search results.']);
    else out.push(['ok', `Title length is good (${t.length} characters).`]);
    if (letters.length > 8 && letters === letters.toUpperCase()) out.push(['warn', 'The title is all capitals. Mixed case is easier to read.']);
    out.push(d.length < 200
      ? ['warn', `The description is short (${d.length} characters). Say what happens and why it is worth watching, in at least 200 characters.`]
      : ['ok', 'The description has enough detail for search and viewers.']);
    if (!tags.length) out.push(['info', 'Add a few tags: the words people search for, such as the keyword ideas above.']);
    else if (tags.length > 15) out.push(['warn', 'More than 15 tags can look like spam. Keep the most accurate ones.']);
    else out.push(['ok', `${tags.length} tag${tags.length === 1 ? '' : 's'}.`]);
    if (tagChars > 480) out.push(['warn', 'The tags are too long together. YouTube allows about 500 characters in all.']);
    if (hashes > 3) out.push(['warn', `You have ${hashes} hashtags. YouTube shows only the first three above the title.`]);
    out.push(/(^|\s)\d{1,2}:\d{2}/m.test(d)
      ? ['ok', 'Timestamps found. YouTube turns them into chapters.']
      : ['info', 'For longer videos, add timestamps such as 0:00 so viewers can jump around.']);
    out.push(['info', 'After uploading, add a clear thumbnail in YouTube Studio: bright, readable and 1280 × 720.']);
    if (D.kids) out.push(['info', 'Made for kids turns off comments and some features on YouTube.']);
    if (D.privacy === 'public') out.push(['info', 'Public videos can be found and shared by anyone.']);
    return out;
  }
  const growHTML = (D) => checks(D).map(([k, txt]) => `<li class="st-check-row ${k}">${icon(k === 'ok' ? 'check' : k === 'warn' ? 'alert' : 'info', 'sm')}<span>${esc(txt)}</span></li>`).join('');
  const ideasHTML = (D) => (D.ideas.length
    ? `<p class="label">Keyword ideas, tap to add as tags</p><div class="st-chip-row">${D.ideas.map((x) => `<button class="st-chip" type="button" data-st="idea" data-idea="${esc(x)}">${icon('plus', 'sm')}${esc(x)}</button>`).join('')}</div>`
    : '');

  function renderCreate() {
    const D = draft();
    root.innerHTML = `${bar('New video')}<div class="so-body">
      <p class="st-lead">Upload a video from this phone to your YouTube channel. It starts as <b>Private</b>, so only you can see it until you change that.</p>
      <form class="so-form" id="stForm" novalidate>
        <label class="so-label" for="stTitle">Title <span class="st-count" id="stTitleN">${D.title.length}/100</span></label>
        <input class="so-input" id="stTitle" maxlength="100" value="${esc(D.title)}" autocomplete="off">
        <label class="so-label" for="stDesc">Description <span class="st-count" id="stDescN">${D.desc.length}/5000</span></label>
        <textarea class="so-input st-area" id="stDesc" rows="5" maxlength="5000">${esc(D.desc)}</textarea>
        <label class="so-label" for="stTags">Tags, separated by commas</label>
        <input class="so-input" id="stTags" value="${esc(D.tags)}" autocomplete="off" placeholder="cooking, quick dinner">
        <div id="stIdeas" aria-live="polite">${ideasHTML(D)}</div>
        <p class="label">Who can see it</p>
        <div class="seg" role="radiogroup" aria-label="Who can see it">${VIS.map(([v, l]) => `<button type="button" role="radio" data-st="vis" data-v="${v}" aria-checked="${D.privacy === v}">${l}</button>`).join('')}</div>
        <label class="so-label" for="stCat">Category</label>
        <select class="so-input st-select" id="stCat">${CATS.map(([v, l]) => `<option value="${v}"${D.category === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <label class="st-kids"><input type="checkbox" id="stKids"${D.kids ? ' checked' : ''}> Made for kids</label>
        <section class="st-grow" aria-labelledby="stGrowT"><h3 class="label" id="stGrowT">Before you upload</h3><ul class="st-checks" id="stChecks">${growHTML(D)}</ul></section>
        <p class="fine">These checks follow YouTube's own advice. Pulsewave can't promise views. Buying views, fake likes or spam tags breaks YouTube's rules and can get a channel removed.</p>
        ${NATIVE ? '' : '<p class="fine">Uploading needs the Pulsewave Android app, signed in with Google.</p>'}
        <p class="so-err" id="stErr" role="alert" hidden></p>
        <div class="st-prog" id="stProg" hidden><div class="st-bar"><i id="stBar"></i></div><p class="so-empty" id="stPhase" role="status"></p><div id="stOpenWrap"></div></div>
        <button class="btn primary big" type="submit" id="stGo"${NATIVE && !S.busy ? '' : ' disabled'}>${icon('upload', 'sm')}Choose a video and upload</button>
      </form></div>`;
    paintProg();
  }
  function updateGrow() {
    const box = $('#stChecks', root);
    if (box) box.innerHTML = growHTML(draft());
  }
  function renderIdeas() {
    const box = $('#stIdeas', root);
    if (box) box.innerHTML = ideasHTML(draft());
  }
  function scheduleIdeas() {
    clearTimeout(S.ideaTimer);
    const tok = ++S.ideaTok;
    S.ideaTimer = setTimeout(async () => {
      const D = draft();
      const q = D.title.trim().split(/\s+/).slice(0, 4).join(' ');
      if (q.length < 3) { D.ideas = []; renderIdeas(); return; }
      try {
        const d = await PW.api(`/api/suggest?q=${encodeURIComponent(q)}`);
        if (tok !== S.ideaTok) return;
        const have = tagList(D).map((x) => x.toLowerCase());
        D.ideas = (d.items || []).filter((x) => typeof x === 'string' && !have.includes(x.toLowerCase())).slice(0, 8);
        renderIdeas();
      } catch { /* keyword ideas are optional */ }
    }, 500);
  }
  function fieldErr(msg) {
    const e = $('#stErr', root);
    if (!e) { if (msg) toast(msg, 'bad'); return; }
    e.textContent = msg;
    e.hidden = !msg;
  }
  function setProg(pct, text, link) {
    S.prog = { pct, text, link: link || '' };
    paintProg();
  }
  function paintProg() {
    const p = $('#stProg', root);
    if (!p || !S.prog) return;
    p.hidden = false;
    $('#stBar', root).style.width = `${S.prog.pct}%`;
    $('#stPhase', root).textContent = S.prog.text;
    $('#stOpenWrap', root).innerHTML = S.prog.link;
    const go = $('#stGo', root);
    if (go) go.disabled = S.busy || !NATIVE;
  }

  function startUpload() {
    const D = draft();
    fieldErr('');
    if (!NATIVE) { fieldErr('Uploading needs the Pulsewave Android app, signed in with Google.'); return; }
    if (!D.title.trim()) { fieldErr('Give your video a title first.'); return; }
    if (S.busy) return;
    const meta = JSON.stringify({
      title: D.title.trim(), description: D.desc, tags: tagList(D).slice(0, 30), privacy: D.privacy, category: D.category, madeForKids: D.kids,
    });
    S.busy = true;
    S.prog = null;
    setProg(0, 'Choose a video from your phone…');
    if (!native('googleUpload', meta)) {
      S.busy = false;
      S.prog = null;
      fieldErr('Pulsewave could not open the video picker.');
      renderCreate();
    }
  }
  function onUpload(r) {
    if (r.phase === 'picked') { setProg(0, 'Video chosen. Checking your Google sign-in…'); return; }
    if (r.phase === 'progress') { setProg(Number(r.pct) || 0, `Uploading… ${Number(r.pct) || 0}%`); return; }
    if (r.phase === 'done') {
      S.busy = false;
      const id = /^[\w-]{11}$/.test(String(r.id || '')) ? r.id : '';
      const link = id ? `<a class="btn wide st-open" href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener">Open on YouTube</a>` : '';
      setProg(100, 'Uploaded. YouTube is processing it. It stays Private until you change that on YouTube.', link);
      toast('Uploaded to your channel.', 'ok');
      return;
    }
    S.busy = false;
    if (r.phase === 'cancelled') {
      S.prog = null;
      if (root.classList.contains('open') && S.stack.at(-1) === 'create') renderCreate();
      toast('No video was chosen.', 'info');
      return;
    }
    S.prog = null;
    if (S.stack.at(-1) === 'create') { renderCreate(); fieldErr(String(r.message || 'The upload did not finish.')); }
    toast(String(r.message || 'The upload did not finish.').slice(0, 300), r.code === 'BUSY' ? 'info' : 'bad');
  }

  /* ---------- subscriber counts ---------- */
  function renderSubs() {
    const list = store.get('pw.gsubs', []) || [];
    const snap = store.get('pw.subcounts', null);
    const counts = snap && snap.counts ? snap.counts : {};
    const prev = snap && snap.prev ? snap.prev : null;
    const rows = list.slice().sort((a, b) => (typeof counts[b.id] === 'number' ? counts[b.id] : -2) - (typeof counts[a.id] === 'number' ? counts[a.id] : -2)).map((c) => {
      const n = counts[c.id];
      const hasN = typeof n === 'number' && n >= 0;
      let change = '';
      if (hasN && prev && prev.counts && typeof prev.counts[c.id] === 'number' && prev.counts[c.id] >= 0) {
        const d = n - prev.counts[c.id];
        change = d === 0 ? 'No change' : `${d > 0 ? '+' : '−'}${compact.format(Math.abs(d))} since ${dateText(prev.at)}`;
      }
      const img = c.avatar ? `<img src="${esc(c.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '';
      return `<div class="so-row static"><span class="av sm" style="--h:${hueOf(c.id)}">${img || esc(firstChar(c.name || c.id))}</span>
        <span class="so-text"><b>${esc(c.name || 'Channel')}</b><span class="so-prev">${esc(change || (snap ? '' : 'Check to see the count'))}</span></span>
        <span class="so-side">${hasN ? `<b>${esc(compact.format(n))}</b>` : (snap ? '<span>Hidden</span>' : '')}</span></div>`;
    }).join('');
    const can = NATIVE && list.length > 0 && !S.counting;
    root.innerHTML = `${bar('Subscriber counts')}<div class="so-body">
      <p class="st-lead">How many subscribers your channels have, and how much they changed since your last check.</p>
      <button class="btn primary big" type="button" data-st="check-counts" id="subCheck"${can ? '' : ' disabled'}>${S.counting ? 'Checking…' : 'Check counts'}</button>
      ${snap ? `<p class="fine">Last checked ${esc(dateText(snap.at))}.</p>` : ''}
      ${!NATIVE ? '<p class="fine">Counts come from the Pulsewave Android app, signed in with Google.</p>' : ''}
      ${!list.length ? '<div class="state"><p>No subscriptions here yet. Sign in with Google under You to bring them in.</p></div>' : `<div class="list">${rows}</div>`}
      <p class="fine">Subscriber counts can lag behind YouTube by a day, and channels that hide their count show "Hidden".</p>
    </div>`;
  }
  function checkCounts() {
    const ids = (store.get('pw.gsubs', []) || []).map((c) => c.id).slice(0, 100);
    if (!ids.length || S.counting) return;
    S.counting = true;
    renderSubs();
    if (!native('googleCounts', JSON.stringify(ids))) {
      S.counting = false;
      toast('Counts need the Pulsewave Android app.', 'info');
      renderSubs();
    }
  }
  function onCounts(r) {
    S.counting = false;
    if (!r.ok) {
      toast(String(r.message || 'Counts could not be checked.').slice(0, 300), r.code === 'CANCELLED' ? 'info' : 'bad');
    } else {
      const old = store.get('pw.subcounts', null);
      const counts = {};
      for (const it of (Array.isArray(r.items) ? r.items : [])) {
        if (it && typeof it.id === 'string') counts[it.id] = typeof it.count === 'number' && it.count >= 0 ? it.count : null;
      }
      store.set('pw.subcounts', { at: Date.now(), counts, prev: old ? { at: old.at, counts: old.counts } : null });
      toast('Counts updated.', 'ok');
    }
    if (S.stack.at(-1) === 'subs') renderSubs();
  }

  /* ---------- About ---------- */
  function renderAbout() {
    root.innerHTML = `${bar('About Pulsewave')}<div class="so-body st-about">
      <p class="st-lead">A YouTube app for searching, watching, downloading and sharing, with stories, messages, comments and a way to upload your own videos.</p>
      <h3 class="label">What is kept, and where</h3>
      <ul class="st-list">
        <li>Your phone keeps your Google sign-in, saved downloads, history, likes and subscriber counts.</li>
        <li>Downloads are made on the server that runs Pulsewave. Only save videos you have the right to keep.</li>
        <li>Friends accounts, stories and messages are kept on the Pulsewave server you connect to. Messages are not end-to-end encrypted, so whoever runs that server can read them.</li>
      </ul>
      <h3 class="label">What Google allows Pulsewave to do</h3>
      <ul class="st-list">
        <li>Read your subscriptions and channel name.</li>
        <li>Like videos and post comments, only when you tap Like or send a comment.</li>
        <li>Upload a video, only when you choose one to upload. Uploads start as Private.</li>
      </ul>
      <h3 class="label">Credits</h3>
      <p class="fine">Icons by Lucide. Font: Inter. Downloads use yt-dlp and ffmpeg.</p>
      <p class="fine">Pulsewave is not made by, endorsed by or affiliated with YouTube or Google.</p>
    </div>`;
  }

  /* ---------- comments under a video (on the watch sheet) ---------- */
  const when = (at) => { const t = new Date(at); return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
  function setNote(text) {
    const n = $('#wcNote');
    if (!n) return;
    n.textContent = text || '';
    n.hidden = !text;
  }
  function paintComments() {
    $('#wcList').innerHTML = C.items.map((c) => `<article class="w-cm">
        <span class="av sm" style="--h:${hueOf(c.author || '?')}">${c.avatar ? `<img src="${esc(c.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : esc(firstChar(c.author || '?'))}</span>
        <div class="w-cm-body"><p class="w-cm-head"><b>${esc(c.author || 'Viewer')}</b> <small>${esc(when(c.at))}</small></p>
        <p class="w-cm-text">${esc(c.text)}</p>
        ${c.likes > 0 ? `<p class="w-cm-like">${icon('thumbs-up', 'sm')}${esc(compact.format(c.likes))}</p>` : ''}</div></article>`).join('');
  }
  function watchComments(item) {
    C.id = item.id;
    C.items = [];
    C.busy = false;
    $('#wComments').hidden = false;
    $('#wcList').innerHTML = '';
    const canUse = NATIVE && signedIn();
    $('#wcForm').hidden = !canUse;
    if (!NATIVE) setNote('Comments show in the Pulsewave Android app, signed in with Google.');
    else if (!signedIn()) setNote('Sign in with Google under You to read and post comments.');
    else { setNote('Loading comments…'); native('googleComments', item.id); }
  }
  function onComments(r) {
    if (r.id !== C.id) return;
    if (!r.ok) {
      setNote(r.code === 'COMMENTS_OFF' ? 'Comments are turned off for this video.' : String(r.message || 'Comments could not be loaded.').slice(0, 300));
      return;
    }
    C.items = Array.isArray(r.items) ? r.items : [];
    paintComments();
    setNote(C.items.length ? '' : 'No comments yet. Be the first.');
  }
  function onCommentPosted(r) {
    C.busy = false;
    if (r.id !== C.id) return;
    if (!r.ok) { toast(String(r.message || 'Comment not posted.').slice(0, 300), r.code === 'CANCELLED' ? 'info' : 'bad'); return; }
    const p = r.posted || {};
    C.items.unshift({ id: p.id || '', author: 'You', avatar: '', text: String(p.text || ''), likes: 0, at: new Date().toISOString() });
    $('#wcIn').value = '';
    paintComments();
    setNote('');
    toast('Comment posted.', 'ok');
  }

  /* ---------- wiring ---------- */
  PW.on('google', (r) => {
    if (r.kind === 'upload') onUpload(r);
    else if (r.kind === 'comments') onComments(r);
    else if (r.kind === 'comment') onCommentPosted(r);
    else if (r.kind === 'counts') onCounts(r);
  });
  PW.on('watch', (item) => { if (item && item.id) watchComments(item); });

  document.addEventListener('click', (e) => {
    const create = e.target.closest('#createBtn');
    if (create) { open('create'); return; }
    const story = e.target.closest('[data-story], #wStory');
    if (story) {
      const w = PW.watching();
      const fromWatch = story.id === 'wStory';
      const id = fromWatch ? (w && w.id) : story.dataset.story;
      const title = fromWatch ? (w && w.title) : story.dataset.title;
      const channel = fromWatch ? (w && w.channel) : story.dataset.channel;
      if (id && window.Social) window.Social.storyVideo(id, title || 'YouTube video', channel || '');
      return;
    }
    const b = e.target.closest('[data-st]');
    if (!b || !root.contains(b)) {
      const open2 = e.target.closest('[data-st="open"]');
      if (open2) open(open2.dataset.s);
      return;
    }
    const act = b.dataset.st;
    const D = draft();
    switch (act) {
      case 'back': back(); break;
      case 'open': open(b.dataset.s); break;
      case 'vis':
        D.privacy = b.dataset.v;
        b.parentElement.querySelectorAll('[data-st=vis]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        updateGrow();
        break;
      case 'idea': {
        const tags = tagList(D);
        if (!tags.some((x) => x.toLowerCase() === b.dataset.idea.toLowerCase())) tags.push(b.dataset.idea);
        D.tags = tags.join(', ');
        $('#stTags', root).value = D.tags;
        D.ideas = D.ideas.filter((x) => x !== b.dataset.idea);
        renderIdeas();
        updateGrow();
        break;
      }
      case 'check-counts': checkCounts(); break;
      default: break;
    }
  });
  document.addEventListener('submit', (e) => {
    if (e.target.id === 'stForm') { e.preventDefault(); startUpload(); return; }
    if (e.target.id === 'wcForm') {
      e.preventDefault();
      const t = $('#wcIn').value.trim();
      if (!t || C.busy || !C.id) return;
      C.busy = true;
      if (!native('googleComment', C.id, t)) { C.busy = false; toast('Comments need the Pulsewave Android app.', 'info'); }
    }
  });
  root.addEventListener('input', (e) => {
    const D = draft();
    const id = e.target.id;
    if (id === 'stTitle') {
      D.title = e.target.value;
      $('#stTitleN', root).textContent = `${D.title.length}/100`;
      scheduleIdeas();
      updateGrow();
    } else if (id === 'stDesc') {
      D.desc = e.target.value;
      $('#stDescN', root).textContent = `${D.desc.length}/5000`;
      updateGrow();
    } else if (id === 'stTags') {
      D.tags = e.target.value;
      updateGrow();
    }
  });
  root.addEventListener('change', (e) => {
    const D = draft();
    if (e.target.id === 'stCat') D.category = e.target.value;
    if (e.target.id === 'stKids') { D.kids = e.target.checked; updateGrow(); }
  });

  /* the You tab's menu of tools */
  const extras = $('#extrasCard');
  if (extras) {
    extras.innerHTML = `
      <button class="menu-row" type="button" data-st="open" data-s="create">${icon('upload')}<span class="grow"><b>Create a video</b><small>Upload to your YouTube channel, with growth checks</small></span>${icon('chevron-right', 'sm')}</button>
      <button class="menu-row" type="button" data-st="open" data-s="subs">${icon('trending')}<span class="grow"><b>Subscriber counts</b><small>See how your channels are growing</small></span>${icon('chevron-right', 'sm')}</button>
      <button class="menu-row" type="button" data-st="open" data-s="about">${icon('info')}<span class="grow"><b>About Pulsewave</b><small>What the app does and what it keeps</small></span>${icon('chevron-right', 'sm')}</button>`;
  }
  // the Create button only makes sense when Friends is not needed; it is always shown
  window.Studio = { open };
})();
