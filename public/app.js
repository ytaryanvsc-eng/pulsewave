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
  const fmtViews = (n) => (n ? `${new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n)} views` : '');
  const fmtSize = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(1)} MB`);
  const qLabel = (type, q) => (type === 'mp3' ? `${q} kbps` : `${q}p`);
  const isActive = (d) => d.status === 'queued' || d.status === 'downloading' || d.status === 'processing';
  const typeIcon = (type) => (type === 'mp3' ? 'music' : 'film');

  const QUALITY = {
    mp3: [['128', 'Small file'], ['192', 'Balanced'], ['320', 'Best quality']],
    mp4: [['360', 'Smallest'], ['480', 'Standard'], ['720', 'HD'], ['1080', 'Full HD']],
  };
  const HINT = {
    mp3: 'Audio only, with cover art and song tags.',
    mp4: 'Video and sound together, in a format every phone and TV plays.',
  };
  const SUGGEST = ['Blinding Lights', 'lofi study beats', 'Arijit Singh', 'Diljit Dosanjh', 'Believer', 'Interstellar theme'];

  /* ---------- state ---------- */
  const state = {
    tab: 'search',
    query: '',
    results: [],
    ctl: null,
    downloads: store.get('pw.downloads', []),
    prefs: Object.assign({ mp3: '192', mp4: '720' }, store.get('pw.prefs', {})),
    recent: store.get('pw.recent', []),
    sheet: null,
    ttlMin: 30,
  };
  const streams = new Map();

  const els = {
    form: $('#form'), field: $('#field'), input: $('#q'), clear: $('#clear'),
    hero: $('#hero'), home: $('#home'), results: $('#results'),
    suggest: $('#suggest'), recent: $('#recent'), recentWrap: $('#recentWrap'),
    dlList: $('#dlList'), dlListWrap: $('#dlListWrap'), dlEmpty: $('#dlEmpty'), dlHead: $('#dlHead'),
    nav: $('#nav'), badge: $('#badge'),
    scrim: $('#scrim'), sheet: $('#sheet'), grab: $('#grab'),
    toasts: $('#toasts'), banners: $('#banners'), install: $('#install'), serverBtn: $('#serverBtn'),
  };

  const persist = () => store.set('pw.downloads', state.downloads.slice(0, 50));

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

  /* ---------- home chips ---------- */
  function renderHome() {
    const chip = (s) => `<button class="chip" type="button" data-q="${esc(s)}">${esc(s)}</button>`;
    els.suggest.innerHTML = SUGGEST.map(chip).join('');
    els.recentWrap.hidden = !state.recent.length;
    els.recent.innerHTML = state.recent.map(chip).join('');
  }
  function saveRecent(q) {
    state.recent = [q, ...state.recent.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 6);
    store.set('pw.recent', state.recent);
    renderHome();
  }

  /* ---------- search ---------- */
  function showSkeleton() {
    const row = '<div class="row skel"><div class="row-open"><div class="thumb"></div><div class="info"><div class="sk-line"></div><div class="sk-line"></div><div class="sk-line short"></div></div></div><div class="row-actions"><div class="sk-btn"></div><div class="sk-btn"></div></div></div>';
    els.results.innerHTML = `<p class="res-head">Searching YouTube…</p><div class="list" aria-busy="true">${row.repeat(3)}</div>`;
  }

  function collapseHome(on) {
    els.hero.toggleAttribute('data-collapsed', on);
    els.home.toggleAttribute('data-collapsed', on);
  }

  async function search(raw) {
    const q = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!q) { els.input.focus(); return; }
    if (state.tab !== 'search') setTab('search');
    els.input.value = q;
    els.field.classList.add('has-text');
    els.input.blur();
    state.query = q;
    if (state.ctl) state.ctl.abort();
    const ctl = (state.ctl = new AbortController());
    collapseHome(true);
    showSkeleton();
    try {
      const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: ctl.signal });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Search failed. Try again.');
      state.results = data.items || [];
      saveRecent(q);
      renderResults();
    } catch (e) {
      if (e.name === 'AbortError') return;
      const offline = e instanceof TypeError;
      renderState('alert', offline ? "Can't reach the server" : "Search didn't work",
        offline ? 'Check your connection and that the Pulsewave server is running.' : e.message, true);
    }
  }

  function actBtn(id, type) {
    return `<button class="act" type="button" data-dl="${type}" data-id="${id}" aria-label="Download ${type.toUpperCase()}">${icon(typeIcon(type), 'sm')}<span class="lbl">${type.toUpperCase()}</span></button>`;
  }

  function rowHTML(it) {
    const views = fmtViews(it.views);
    return `<article class="row">
      <button class="row-open" type="button" data-open="${it.id}" aria-label="Preview and choose quality: ${esc(it.title)}">
        <span class="thumb"><img src="${esc(it.thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"><span class="dur">${esc(it.durationText)}</span></span>
        <span class="info"><span class="title">${esc(it.title)}</span><span class="meta">${esc(it.channel)}</span>${views ? `<span class="meta">${esc(views)}</span>` : ''}</span>
      </button>
      <div class="row-actions">${actBtn(it.id, 'mp3')}${actBtn(it.id, 'mp4')}</div>
    </article>`;
  }

  function renderResults() {
    if (!state.results.length) {
      renderState('search', `No results for “${state.query}”`, 'Check the spelling, or try the artist and the song name together.', false);
      return;
    }
    els.results.innerHTML = `<p class="res-head">${state.results.length} results for <b>${esc(state.query)}</b>. Tap one to preview it.</p><div class="list">${state.results.map(rowHTML).join('')}</div>`;
    syncButtons();
  }

  function renderState(ic, title, text, retry) {
    els.results.innerHTML = `<div class="state">${icon(ic)}<h2>${esc(title)}</h2><p>${esc(text)}</p>${retry ? '<button class="btn primary" type="button" data-retry>Try again</button>' : ''}</div>`;
  }

  /* ---------- result buttons reflect download state ---------- */
  function jobFor(vid, type) {
    return state.downloads.find((d) => d.vid === vid && d.type === type && isActive(d))
      || state.downloads.find((d) => d.vid === vid && d.type === type && d.status === 'done' && Date.now() - (d.doneAt || 0) < 10 * 60 * 1000);
  }
  function syncButtons(vid) {
    $$('.act[data-dl]', els.results).forEach((b) => {
      if (vid && b.dataset.id !== vid) return;
      const type = b.dataset.dl;
      const j = jobFor(b.dataset.id, type);
      const lbl = $('.lbl', b);
      const use = $('use', b);
      if (j && isActive(j)) {
        b.dataset.state = 'busy';
        b.style.setProperty('--p', j.percent);
        lbl.textContent = j.status === 'queued' ? 'Queued' : j.status === 'processing' ? 'Converting' : `${Math.round(j.percent)}%`;
        use.setAttribute('href', `#i-${typeIcon(type)}`);
      } else if (j) {
        b.dataset.state = 'done';
        b.style.setProperty('--p', 0);
        lbl.textContent = 'Saved';
        use.setAttribute('href', '#i-check');
      } else {
        delete b.dataset.state;
        b.style.setProperty('--p', 0);
        lbl.textContent = type.toUpperCase();
        use.setAttribute('href', `#i-${typeIcon(type)}`);
      }
    });
  }

  /* ---------- downloads ---------- */
  async function startDownload(item, type, quality) {
    quality = quality || state.prefs[type];
    const dup = state.downloads.find((d) => d.vid === item.id && d.type === type && d.quality === quality && isActive(d));
    if (dup) { toast('Already downloading this one.', 'info', { label: 'View', fn: () => setTab('downloads') }); return; }

    let data;
    try {
      const r = await fetch('/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, type, quality }),
      });
      data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Could not start the download.');
    } catch (e) {
      toast(e instanceof TypeError ? "Can't reach the server. Check your connection." : e.message, 'bad');
      return;
    }

    const entry = {
      jobId: data.jobId, vid: item.id, title: item.title, channel: item.channel, thumb: item.thumb,
      type, quality, status: 'queued', stage: 'Queued', percent: 0, speed: '', eta: '',
      filename: null, size: 0, error: null, createdAt: Date.now(), doneAt: 0, saved: false,
    };
    state.downloads.unshift(entry);
    persist();
    renderDownloads();
    syncButtons(item.id);
    toast(`Started ${type.toUpperCase()}: ${item.title}`, 'ok', { label: 'View', fn: () => setTab('downloads') });
    follow(entry);
  }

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
      persist();
      toast(`Ready: ${entry.title}`, 'ok');
      if (!entry.saved) { entry.saved = true; triggerSave(entry); persist(); }
    }
    if (j.status === 'error') {
      persist();
      toast(entry.error || 'Download failed.', 'bad');
    }
    if (changed) renderDownloads(); else paintProgress(entry);
    syncButtons(entry.vid);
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
      persist();
      renderDownloads();
      syncButtons(entry.vid);
      toast('That file expired. Retry to download it again.', 'bad');
    }
  }

  function removeEntry(jobId) {
    const es = streams.get(jobId);
    if (es) { es.close(); streams.delete(jobId); }
    const e = state.downloads.find((d) => d.jobId === jobId);
    state.downloads = state.downloads.filter((d) => d.jobId !== jobId);
    persist();
    renderDownloads();
    if (e) syncButtons(e.vid);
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
      <span class="dl-thumb"><img src="${esc(d.thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>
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
      startDownload({ id: d.vid, title: d.title, channel: d.channel, thumb: d.thumb }, d.type, d.quality);
    }
  });

  $('#clearDone').addEventListener('click', () => {
    state.downloads = state.downloads.filter(isActive);
    persist();
    renderDownloads();
    syncButtons();
  });

  /* ---------- tabs ---------- */
  let switching = false;
  function setTab(tab) {
    if (tab === state.tab || switching) return;
    switching = true;
    const from = $(`#view-${state.tab}`);
    const to = $(`#view-${tab}`);
    state.tab = tab;
    $$('button[data-tab]', els.nav).forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
    from.classList.remove('is-active');
    from.classList.add('is-leaving');
    setTimeout(() => {
      from.hidden = true;
      from.classList.remove('is-leaving');
      to.hidden = false;
      window.scrollTo(0, 0);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        to.classList.add('is-active');
        switching = false;
      }));
    }, reduce ? 0 : 150);
  }
  $$('button[data-tab]', els.nav).forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#goSearch').addEventListener('click', () => { setTab('search'); setTimeout(() => els.input.focus(), 350); });

  /* ---------- bottom sheet ---------- */
  let lastFocus = null;
  function openSheet(item) {
    state.sheet = { item, type: 'mp3', quality: state.prefs.mp3 };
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
    document.body.classList.remove('lock');
    setTimeout(() => { if (!state.sheet) $('#preview').innerHTML = ''; }, 300);
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  function paintSheet(full) {
    const { item, type, quality } = state.sheet;
    els.sheet.dataset.type = type;
    if (full) {
      $('#sheetTitle').textContent = item.title;
      $('#sheetMeta').textContent = [item.channel, item.durationText, fmtViews(item.views)].filter(Boolean).join(' · ');
      $('#preview').innerHTML = `<button class="pv" type="button" aria-label="Play preview"><img src="${esc(item.thumb)}" alt="" referrerpolicy="no-referrer"><span class="pv-play">${icon('play')}</span></button>`;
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
  $('#preview').addEventListener('click', (e) => {
    if (!e.target.closest('.pv') || !state.sheet) return;
    const id = state.sheet.item.id;
    $('#preview').innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0" title="Preview" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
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
    if (!state.sheet) return;
    if (e.key === 'Escape') { closeSheet(); return; }
    if (e.key === 'Tab') {
      const f = $$('button, iframe, [href]', els.sheet).filter((x) => !x.disabled && x.offsetParent !== null);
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

  /* ---------- wiring ---------- */
  els.form.addEventListener('submit', (e) => { e.preventDefault(); search(els.input.value); });
  els.input.addEventListener('input', () => els.field.classList.toggle('has-text', !!els.input.value));
  els.clear.addEventListener('click', () => {
    els.input.value = '';
    els.field.classList.remove('has-text');
    els.input.focus();
  });

  document.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-q]');
    if (chip) { search(chip.dataset.q); return; }
    if (e.target.closest('[data-retry]')) search(state.query);
  });

  els.results.addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) {
      const it = state.results.find((r) => r.id === open.dataset.open);
      if (it) openSheet(it);
      return;
    }
    const btn = e.target.closest('.act[data-dl]');
    if (!btn) return;
    if (btn.dataset.state) { setTab('downloads'); return; }
    const it = state.results.find((r) => r.id === btn.dataset.id);
    if (it) startDownload(it, btn.dataset.dl);
  });
  els.results.addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
  $('#clearRecent').addEventListener('click', () => { state.recent = []; store.set('pw.recent', []); renderHome(); });

  function resetHome() {
    if (state.ctl) state.ctl.abort();
    state.results = [];
    state.query = '';
    els.results.innerHTML = '';
    els.input.value = '';
    els.field.classList.remove('has-text');
    collapseHome(false);
    window.scrollTo(0, 0);
  }
  $('#logo').addEventListener('click', (e) => {
    e.preventDefault();
    resetHome();
    if (state.tab !== 'search') setTab('search');
  });

  // Used by the Android app's back button: returns true when the page handled it.
  window.__pwBack = () => {
    if (state.sheet) { closeSheet(); return true; }
    if (state.tab !== 'search') { setTab('search'); return true; }
    if (state.query || state.results.length) { resetHome(); return true; }
    return false;
  };

  /* ---------- Android app: let people change the server ---------- */
  if (window.Android && typeof window.Android.openSettings === 'function') {
    els.serverBtn.hidden = false;
    els.serverBtn.addEventListener('click', () => window.Android.openSettings());
  }

  /* ---------- install prompt + service worker ---------- */
  let deferredInstall = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; els.install.hidden = false; });
  els.install.addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null;
    els.install.hidden = true;
  });
  addEventListener('appinstalled', () => { els.install.hidden = true; });
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));

  /* ---------- server health ---------- */
  async function health() {
    try {
      const r = await fetch('/api/health');
      const h = await r.json();
      if (h.ttlMin) state.ttlMin = h.ttlMin;
      const msgs = [];
      if (!h.ytdlp || !h.ytdlp.ok) msgs.push("yt-dlp isn't installed on the server, so search and downloads won't work. See the README.");
      if (!h.ffmpeg || !h.ffmpeg.ok) msgs.push("ffmpeg isn't installed on the server, so MP3 and MP4 files can't be made. See the README.");
      els.banners.innerHTML = msgs.map((m) => `<div class="banner">${icon('alert')}<p>${m}</p></div>`).join('');
    } catch { /* offline: the search error explains it */ }
  }

  /* ---------- boot ---------- */
  renderHome();
  renderDownloads();
  state.downloads.filter(isActive).forEach(follow);
  health();
  const q0 = new URLSearchParams(location.search).get('q');
  if (q0) search(q0);
})();
