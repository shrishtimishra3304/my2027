/* My 2027 - app.js. Created using Anthropic Claude.
 *
 * How it works: S holds your data, UI holds what is on screen. Every button has a
 * data-act="name" attribute that runs ACTIONS.name. After a change we save through
 * Store (storage.js, or storage-cloud.js when logged in), update S, and call refresh() to redraw.
 * All text typed by the user goes through esc() before it reaches the page.
 */
(function () {
  'use strict';

  // ================= small helpers =================
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const sum = (arr, fn) => arr.reduce((t, x) => t + fn(x), 0);
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MOODS = [null, ['😭', 'Awful'], ['😢', 'Sad'], ['😕', 'Meh'], ['😐', 'Okay'], ['🙂', 'Good'], ['😄', 'Happy'], ['🤩', 'Amazing']];
  const BADGES = [[7, '🌱', 'First week'], [30, '🌸', 'Blooming'], [100, '🦄', 'Magical'], [365, '👑', 'Full year']];
  const EMOJIS = ['📚', '🏃‍♀️', '💧', '🧘‍♀️', '🎨', '🎸', '🥗', '😴', '💊', '🧹', '✍️', '🌿'];
  const BOOK_YEAR = 2027;
  const MAX_PHOTOS = 8; // per page

  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
  }

  // Dates are plain local "YYYY-MM-DD" strings everywhere, so time zones cannot shift them.
  const pad = (n) => String(n).padStart(2, '0');
  const mk = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const ymd = (d) => mk(d.getFullYear(), d.getMonth(), d.getDate());
  const today = () => ymd(new Date());
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const monthDays = (y, m) => new Date(y, m + 1, 0).getDate();
  const monthKey = (y, m) => mk(y, m, 1).slice(0, 7);
  const nice = (s, opts) => parse(s).toLocaleDateString(undefined, opts || { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const short = (s) => nice(s, { day: 'numeric', month: 'short', year: 'numeric' });
  const weekStart = (s) => addDays(s, -((parse(s).getDay() + 6) % 7)); // weeks start on Monday

  // ================= state =================
  const cloud = window.Cloud || null; // null in local mode
  let S = { habits: [], checks: new Map(), moods: new Map(), entries: [], settings: {} };
  let byDate = new Map();
  const now0 = new Date();
  const UI = {
    tab: 'today', habitId: null, status: 'loading', problem: '', offer: null, year: now0.getFullYear(), month: now0.getMonth(),
    filter: 'all', search: '', tag: '', favs: false, modal: null, back: null, drawnFor: '',
  };

  let actions = 0, loadedAt = 0;
  async function load(quiet) {
    const before = actions, raw = await Store.getAll();
    if (quiet && before !== actions) return; // you changed something meanwhile: keep that
    loadedAt = Date.now();
    S = {
      // An early version could save a goal of 0; show those as the default of 5.
      habits: raw.habits.map((h) => ({ ...h, weekly_goal: h.weekly_goal || 5 })), entries: raw.entries, settings: raw.settings,
      moods: new Map(raw.moods.map((m) => [m.date, m.score])),
      checks: new Map(raw.habits.map((h) => [h.id, new Set()])),
    };
    for (const c of raw.checks) if (S.checks.has(c.habit_id)) S.checks.get(c.habit_id).add(c.date);
    index();
  }

  function index() {
    S.entries.sort((a, b) => b.date.localeCompare(a.date) || String(b.created_at).localeCompare(String(a.created_at)));
    byDate = new Map();
    for (const e of S.entries) {
      if (!byDate.has(e.date)) byDate.set(e.date, []);
      byDate.get(e.date).push(e);
    }
  }

  const habit = (id) => S.habits.find((h) => h.id === id);
  const entry = (id) => S.entries.find((e) => e.id === id);
  const entriesOn = (date) => byDate.get(date) || [];
  const done = (id, date) => S.checks.get(id).has(date);
  const doneCount = (date) => S.habits.filter((h) => done(h.id, date)).length;
  const photosOf = (entries) => entries.flatMap((e) => e.photos.map((p) => ({ p, e })));

  // ================= numbers =================
  function currentStreak(dates) {
    let d = today(), n = 0;
    if (!dates.has(d)) d = addDays(d, -1); // today not ticked yet does not break the streak
    while (dates.has(d)) { n++; d = addDays(d, -1); }
    return n;
  }
  function bestStreak(dates) {
    let best = 0, run = 0, prev = '';
    for (const d of [...dates].sort()) {
      run = prev && addDays(prev, 1) === d ? run + 1 : 1;
      best = Math.max(best, run);
      prev = d;
    }
    return best;
  }
  const thisWeek = (id) => { const from = weekStart(today()); return [0, 1, 2, 3, 4, 5, 6].filter((i) => done(id, addDays(from, i))).length; };

  // Days of a month that have happened so far (0 for a future month).
  function daysSoFar(y, m) {
    const t = today(), key = monthKey(y, m), cur = t.slice(0, 7);
    return key > cur ? 0 : key === cur ? Number(t.slice(8)) : monthDays(y, m);
  }

  function monthData(y, m, onlyHabit) {
    const key = monthKey(y, m);
    const days = Array.from({ length: monthDays(y, m) }, (_, i) => mk(y, m, i + 1));
    let entries = S.entries.filter((e) => e.date.startsWith(key));
    if (onlyHabit) entries = entries.filter((e) => done(onlyHabit.id, e.date));
    const scores = days.map((d) => S.moods.get(d)).filter(Boolean);
    const habits = (onlyHabit ? [onlyHabit] : S.habits).map((h) => ({ h, n: days.filter((d) => done(h.id, d)).length }));
    const rate = (d) => doneCount(d) * 10 + (S.moods.get(d) || 0) + entriesOn(d).length;
    const best = days.reduce((a, d) => (rate(d) > rate(a) ? d : a));
    // Favorites get first pick of the collage, then everything is put back in date order.
    const photos = photosOf([...entries].sort((a, b) => b.favorite - a.favorite)).slice(0, 12)
      .sort((a, b) => a.e.date.localeCompare(b.e.date));
    return {
      entries, habits, photos, best: rate(best) ? best : null,
      mood: scores.length ? sum(scores, (x) => x) / scores.length : 0,
      activity: entries.length + sum(habits, (x) => x.n),
    };
  }

  // ================= photos =================
  // Turning saved data URLs into blob URLs keeps the page itself small and quick.
  const urls = new Map();
  function blobUrl(dataUrl) {
    if (!urls.has(dataUrl)) {
      const [head, body] = dataUrl.split(',');
      const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
      urls.set(dataUrl, URL.createObjectURL(new Blob([bytes], { type: head.slice(5).split(';')[0] })));
    }
    return urls.get(dataUrl);
  }
  // A photo is either data on this device (ref) or a file in the cloud (path).
  // Locked photos start as their tiny preview; data-full asks for the real one (see below).
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  function full(p) {
    const url = p.ref ? blobUrl(p.ref) : Store.photoUrl(p);
    if (url) return `src="${esc(url)}" data-path="${esc(p.path || '')}"`;
    return `src="${p.thumb ? blobUrl(p.thumb) : BLANK}" data-full="${esc(p.path)}"`;
  }
  const thumb = (p) => (p.thumb ? `src="${blobUrl(p.thumb)}"` : full(p));

  async function reveal(img) {
    const path = img.dataset.full;
    if (!path) return;
    try {
      const url = await Store.openPhoto(path);
      if (img.dataset.full !== path) return;
      img.src = url;
      img.dataset.path = path;
      delete img.dataset.full;
      await img.decode().catch(() => {});
    } catch (err) {
      console.warn('Photo could not be opened:', err);
    }
  }
  // Unlock photos when they come near the screen, not all at once.
  const near = new IntersectionObserver((seen) => {
    for (const s of seen) if (s.isIntersecting) { near.unobserve(s.target); reveal(s.target); }
  }, { rootMargin: '300px' });
  if (cloud) {
    new MutationObserver(() => { for (const img of document.querySelectorAll('img[data-full]')) near.observe(img); })
      .observe(document.body, { childList: true, subtree: true });
    // Only the newest photos stay unlocked. If one went away before it was drawn, open it once more.
    document.addEventListener('error', (ev) => {
      const d = ev.target.dataset;
      if (ev.target.tagName !== 'IMG' || !d.path || d.again) return;
      d.again = '1';
      d.full = d.path;
      reveal(ev.target);
    }, true);
  }

  const toBlob = (canvas, q) => new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not read photo'))), 'image/jpeg', q));
  const toDataUrl = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
  function draw(img, w, h, sx, sy, sw, sh) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); // transparent PNGs get a white background
    g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    return c;
  }
  async function compress(file) {
    const src = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = src;
      await img.decode();
      const W = img.naturalWidth, H = img.naturalHeight, k = Math.min(1, 1000 / Math.max(W, H));
      const shrink = (size) => draw(img, Math.max(1, Math.round(W * k * size)), Math.max(1, Math.round(H * k * size)), 0, 0, W, H);
      const canvas = shrink(1);
      let blob;
      for (const q of [0.7, 0.6, 0.5, 0.4]) {
        blob = await toBlob(canvas, q);
        if (blob.size <= 200 * 1024) break;
      }
      // Very busy pictures can still be large: make those smaller as well.
      for (const size of [0.75, 0.5]) {
        if (blob.size <= 400 * 1024) break;
        blob = await toBlob(shrink(size), 0.4);
      }
      const side = Math.min(W, H);
      const small = await toBlob(draw(img, 96, 96, (W - side) / 2, (H - side) / 2, side, side), 0.65);
      return { ref: await toDataUrl(blob), bytes: blob.size, thumb: await toDataUrl(small) };
    } finally {
      URL.revokeObjectURL(src);
    }
  }

  // ================= shared pieces of page =================
  const empty = (emoji, text) => `<div class="empty"><b aria-hidden="true">${emoji}</b>${text}</div>`;
  const stat = (value, label) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`;
  const pager = (act, label, tag = 'h2', prevOff, nextOff) => `<div class="pager">
    <button class="icon" data-act="${act}" data-n="-1" data-k="${act}-" aria-label="Previous" ${prevOff ? 'disabled' : ''}>◀</button>
    <${tag}>${label}</${tag}>
    <button class="icon" data-act="${act}" data-n="1" data-k="${act}+" aria-label="Next" ${nextOff ? 'disabled' : ''}>▶</button></div>`;

  const mb = (bytes) => { const n = bytes / 1048576; return `${n && n < 10 ? n.toFixed(1) : Math.round(n)} MB`; };
  const FULL = 'Your space is full. Download a backup and delete some old photos to continue.';
  // "extra" is the size of photos on an open page that are not saved yet.
  function usageBar(extra = 0) {
    const u = Store.usage;
    if (!u) return '';
    const total = u.used + extra, share = total / u.limit;
    return `<div class="usage ${share > 0.9 ? 'high' : ''}"><div class="bar" role="progressbar" aria-label="Photo space used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.round(share * 100))}"><i style="width:${Math.min(100, share * 100)}%"></i></div>
      <span class="muted">${mb(total)} / ${mb(u.limit)} used${extra ? ', with the new photos' : ''}</span>
      ${extra && share > 1 ? '<p class="error">These photos will not fit. Remove some, or free up space in Settings.</p>' : share >= 1 ? `<p class="error">${FULL}</p>` : ''}</div>`;
  }
  const unsaved = (draft) => sum(draft.photos.filter((p) => !p.path), (p) => p.bytes);

  const moodPicker = (date) => `<div class="moods" role="group" aria-label="Mood">${MOODS.map((m, i) => m && `
    <button data-act="mood" data-date="${date}" data-n="${i}" data-k="mood${i}" aria-pressed="${S.moods.get(date) === i}"><span aria-hidden="true">${m[0]}</span>${m[1]}</button>`).slice(1).join('')}</div>`;

  function trackerRow(h, date) {
    const on = done(h.id, date), week = thisWeek(h.id), streak = currentStreak(S.checks.get(h.id));
    return `<div class="tracker">
      <button class="tick" data-act="check" data-id="${esc(h.id)}" data-date="${date}" data-k="tick${esc(h.id)}" aria-pressed="${on}" aria-label="${esc(h.name)} done">${on ? '✓' : esc(h.emoji)}</button>
      <div class="info">
        <button class="link name" data-act="habit" data-id="${esc(h.id)}">${esc(h.emoji)} ${esc(h.name)}</button>
        <div class="bar"><i style="width:${Math.min(100, (week / h.weekly_goal) * 100)}%"></i></div>
        <span class="muted">${week}/${h.weekly_goal} this week${week >= h.weekly_goal ? ' 🎉' : ''}</span>
      </div>
      <span class="streak" title="Current streak">🔥 ${streak}</span>
    </div>`;
  }

  const polaroid = ({ p, e }, extra = '') => `<button class="polaroid" data-act="photo" data-id="${esc(e.id)}" data-n="${e.photos.indexOf(p)}" aria-label="Open photo from ${short(e.date)}">
    <img ${full(p)} alt="" loading="lazy">${extra || `<em>${nice(e.date, { day: 'numeric', month: 'short' })}</em>`}</button>`;
  const gallery = (photos) => `<div class="gallery">${photos.map((x) => polaroid(x)).join('')}</div>`;

  function pageCard(e) {
    const more = e.photos.length > 1 ? `<em>+${e.photos.length - 1} more</em>` : '<em></em>';
    return `<article class="page" data-act="entry" data-id="${esc(e.id)}">
      ${e.photos.length ? polaroid({ p: e.photos[0], e }, more) : ''}
      <button class="star" data-act="fav" data-id="${esc(e.id)}" data-k="fav${esc(e.id)}" aria-pressed="${e.favorite}" aria-label="Favorite">${e.favorite ? '★' : '☆'}</button>
      <button class="title" data-act="entry" data-id="${esc(e.id)}">${esc(e.title || 'Untitled page')}</button>
      <div class="date">${short(e.date)}</div>
      ${e.body ? `<p>${esc(e.body.slice(0, 400))}</p>` : ''}
      ${tagChips(e.tags)}
    </article>`;
  }
  const tagChips = (tags) => tags.length ? `<div class="chips">${tags.map((t) => `<button class="chip tag" data-act="tag" data-tag="${esc(t)}" aria-pressed="${UI.tab === 'journal' && UI.tag === t}">#${esc(t)}</button>`).join('')}</div>` : '';
  const pages = (list) => `<div class="masonry">${list.map(pageCard).join('')}</div>`;

  // ================= Today =================
  function onThisDay() {
    const t = today(), y = t.slice(0, 4);
    const years = S.entries.filter((e) => e.date.slice(5) === t.slice(5) && e.date.slice(0, 4) < y);
    if (years.length) return years;
    return S.entries.filter((e) => e.date.slice(8) === t.slice(8) && e.date.slice(0, 4) === y && e.date < t);
  }

  function viewToday() {
    const t = today(), mine = entriesOn(t), past = onThisDay();
    const quiet = new Date().getHours() >= 20 && !mine.length && !doneCount(t);
    return `
      <h2>${nice(t)}</h2>
      ${offerCard()}${lockCard()}${backupCard()}
      ${quiet ? '<div class="card banner"><b>🌙 A little evening nudge</b><p>Nothing saved for today yet. One tick or one sentence is enough.</p></div>' : ''}
      <div class="duo">
        <section class="card bow"><h2>How do you feel?</h2>${moodPicker(t)}</section>
        <section class="card cherry"><h2>Today's trackers</h2>
          ${S.habits.map((h) => trackerRow(h, t)).join('') || empty('🌱', 'No trackers yet. Add something small you want to do often.')}
          <div class="foot"><button class="btn" data-act="habit-form">＋ Add tracker</button></div>
        </section>
      </div>
      <section class="card unicorn"><h2>Today's memories</h2>
        ${mine.length ? pages(mine) : empty('📷', 'No memories yet today.')}
        <div class="foot"><button class="btn main" data-act="write" data-date="${t}">＋ New blank page</button></div>
      </section>
      ${past.length ? `<section class="card"><h2>On this day ✨</h2>${pages(past)}</section>` : ''}`;
  }

  const lastBackup = () => [S.settings.last_backup || '', cloud ? cloud.lastBackup : ''].sort()[1];

  // A nudge when the last backup (or, without one, the first page) is a month old.
  function backupCard() {
    if (!S.entries.length || (S.settings.backup_snooze || '') > today()) return '';
    const last = lastBackup(), first = S.entries.map((e) => String(e.created_at || '').slice(0, 10)).sort()[0];
    if ((last || first) > addDays(today(), -30)) return '';
    return `<section class="card banner"><b>💾 Time for a backup</b><p>${last ? `Your last one was on ${short(last)}.` : 'You have not made one yet.'} It only takes a moment.</p>
      <div class="foot"><button class="btn" data-act="backup-later">Remind me in a week</button><button class="btn main" data-act="backup">${cloud ? 'Download everything' : 'Download backup'}</button></div></section>`;
  }

  // Pages from before passphrases existed are still readable on the server.
  function lockCard() {
    const n = cloud && Store.openLocks;
    if (!n) return '';
    return `<section class="card banner"><b>🔒 ${n === 1 ? 'One older item is' : `${n} older items are`} not locked yet</b>
      <p>Pages and trackers saved before you had a passphrase can still be read by whoever runs this app. Download a backup first, then lock them.</p>
      <div class="foot"><button class="btn" data-act="backup">Download everything</button><button class="btn main" data-act="lock-old">Lock them now</button></div></section>`;
  }

  // Shown once to a new account: bring over what was written before there was a login.
  function offerCard() {
    if (!UI.offer) return '';
    const n = UI.offer.found;
    return `<section class="card banner"><h2>Welcome! 🎀</h2>
      <p>${n ? `There ${n === 1 ? 'is' : 'are'} ${plural(n, 'memory', 'memories')} on this device from before you logged in. Copy them into your account?` : 'Used My 2027 without an account before? Bring your memories along with a backup file.'}</p>
      <div class="foot"><button class="btn" data-act="offer-no">No thanks</button>
      ${n ? '<button class="btn main" data-act="import-local">Import my local memories</button>' : '<button class="btn main" data-act="pick-restore">Choose a backup file</button>'}</div></section>`;
  }

  // ================= one tracker =================
  function trackerPanels(h, year) {
    const all = S.checks.get(h.id), dates = [...all].sort();
    const photos = photosOf(S.entries.filter((e) => all.has(e.date) && e.date.startsWith(year + '-')));
    const heat = MONTHS.map((name, m) => `<div><span>${name.slice(0, 3)}</span>${Array.from({ length: monthDays(year, m) }, (_, i) => {
      const d = mk(year, m, i + 1);
      return `<i class="${all.has(d) ? 'on' : ''}" title="${short(d)}${all.has(d) ? ': done' : ''}"></i>`;
    }).join('')}</div>`).join('');
    const inYear = dates.filter((d) => d.startsWith(year + '-')).length;
    return `
      <section class="card bow"><h2>Streaks</h2><div class="stats">
        ${stat('🔥 ' + currentStreak(all), 'current streak')}${stat('🏆 ' + bestStreak(all), 'best streak')}
        ${stat(all.size, 'total days')}${stat(`${thisWeek(h.id)}/${h.weekly_goal}`, 'this week')}</div></section>
      <section class="card cherry"><h2>Badges</h2><div class="badges">${BADGES.map(([n, emoji, name]) => {
        const when = dates[n - 1]; // the date of the 7th, 30th... check-in
        return `<div class="badge ${when ? '' : 'locked'}"><i aria-hidden="true">${emoji}</i>${name}<br>${when ? short(when) : `${all.size}/${n} days`}</div>`;
      }).join('')}</div></section>
      ${recapCard(year, h)}
      <section class="card"><h2>${year} at a glance</h2>
        <div class="heat" role="img" aria-label="${plural(inYear, 'day')} done in ${year}">${heat}</div></section>
      <section class="card unicorn"><h2>Photos from these days</h2>
        ${photos.length ? gallery(photos) : empty('📷', 'Photos you save on days you did this will show up here.')}</section>`;
  }

  function viewHabit(h) {
    return `<div class="row between"><button class="btn tiny" data-act="habit-back">← Back</button>
        <div class="row"><button class="btn tiny" data-act="habit-form" data-id="${esc(h.id)}">Edit</button>
        <button class="btn tiny danger" data-act="habit-delete" data-id="${esc(h.id)}">Delete</button></div></div>
      <h2>${esc(h.emoji)} ${esc(h.name)}</h2>
      ${pager('year', UI.year)}
      ${trackerPanels(h, UI.year)}`;
  }

  // ================= Journal =================
  function filtered() {
    const q = UI.search.trim().toLowerCase();
    return S.entries.filter((e) => (!UI.favs || e.favorite) && (!UI.tag || e.tags.includes(UI.tag))
      && (!q || [e.title, e.body, e.date, ...e.tags].join('\n').toLowerCase().includes(q)));
  }
  function journalList() {
    const list = filtered();
    if (list.length) return pages(list);
    return `<div class="card">${S.entries.length ? empty('🔍', 'No pages match. Try a different search or filter.') : empty('📖', 'Your journal is waiting for its first page.')}</div>`;
  }
  function viewJournal() {
    const tags = [...new Set(S.entries.flatMap((e) => e.tags))].sort((a, b) => a.localeCompare(b));
    if (UI.tag && !tags.includes(UI.tag)) UI.tag = '';
    return `<div class="row between"><h2>Journal</h2><button class="btn main" data-act="write" data-date="${today()}">＋ New blank page</button></div>
      <div class="card"><input type="search" id="search" data-k="search" placeholder="Search your pages" aria-label="Search your pages" value="${esc(UI.search)}">
        <div class="chips" style="margin-top:12px"><button class="chip" data-act="favs" data-k="favs" aria-pressed="${UI.favs}">★ Favorites</button>
        ${tags.map((t) => `<button class="chip tag" data-act="tag" data-k="tag${esc(t)}" data-tag="${esc(t)}" aria-pressed="${UI.tag === t}">#${esc(t)}</button>`).join('')}</div></div>
      <div id="list">${journalList()}</div>`;
  }

  // ================= Year =================
  function viewYear() {
    const t = today(), total = S.habits.length;
    const months = MONTHS.map((name, m) => {
      const blanks = (new Date(UI.year, m, 1).getDay() + 6) % 7;
      const cells = Array.from({ length: monthDays(UI.year, m) }, (_, i) => {
        const d = mk(UI.year, m, i + 1), n = doneCount(d), list = entriesOn(d);
        const pic = list.find((e) => e.photos.length);
        const cls = ['day', n && 'l' + Math.ceil((n / total) * 4), d === t && 'today', d > t && 'future', pic && 'pic'].filter(Boolean).join(' ');
        const label = [short(d), n && `${n} of ${total} habits`, list.length && plural(list.length, 'memory', 'memories')].filter(Boolean).join(', ');
        return `<button class="${cls}" data-act="day" data-date="${d}" data-k="d${d}" aria-label="${label}">${pic ? `<img ${thumb(pic.photos[0])} alt="" loading="lazy">` : ''}<b>${i + 1}</b>${list.length && !pic ? '<span class="dot"></span>' : ''}</button>`;
      }).join('');
      return `<section class="month"><h3>${name}</h3><div class="days">${[...'MTWTFSS'].map((c) => `<span aria-hidden="true">${c}</span>`).join('')}${'<span></span>'.repeat(blanks)}${cells}</div></section>`;
    }).join('');
    return `${pager('year', UI.year)}
      ${total ? `<div class="chips" style="justify-content:center">${S.habits.map((h) => `<button class="chip" data-act="habit" data-id="${esc(h.id)}">${esc(h.emoji)} ${esc(h.name)}</button>`).join('')}</div>` : ''}
      <div class="key"><span>Fewer habits</span><i></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span>All of them</span></div>
      <div class="year">${months}</div>`;
  }

  // ================= Insights =================
  function statsFor(y, m, d) {
    const soFar = daysSoFar(y, m), total = monthDays(y, m);
    return `<div class="stats">
      ${d.habits.map(({ h, n }) => stat(`${n} of ${plural(soFar, 'day')}`, `${esc(h.emoji)} ${esc(h.name)}${soFar < total ? ', so far' : ''}`)).join('')}
      ${stat(d.entries.length, d.entries.length === 1 ? 'memory' : 'memories')}
      ${d.mood ? stat(`${MOODS[Math.round(d.mood)][0]} ${d.mood.toFixed(1)}`, 'average mood, out of 7') : ''}
      ${d.best ? stat(nice(d.best, { day: 'numeric', month: 'short' }), 'best day') : ''}</div>`;
  }

  function recapCard(year, only) {
    const m = UI.month, d = monthData(year, m, only);
    if (only) { d.mood = 0; d.best = null; }
    const body = !daysSoFar(year, m) ? empty('🌙', 'This month is still ahead of you.')
      : !d.activity && !d.mood ? empty('🍃', 'Nothing saved in this month.')
        : statsFor(year, m, d) + (d.photos.length ? `<div class="section">${gallery(d.photos)}</div>` : '');
    return `<section class="card"><h2>Monthly recap</h2>${pager('month', MONTHS[m], 'h3', m === 0, m === 11)}<div class="section">${body}</div></section>`;
  }

  function wrapped(year) {
    const inYear = (d) => d.startsWith(year + '-');
    const entries = S.entries.filter((e) => inYear(e.date)), photos = photosOf(entries);
    const streaks = S.habits.map((h) => ({ h, n: bestStreak(new Set([...S.checks.get(h.id)].filter(inYear))) })).sort((a, b) => b.n - a.n);
    const counts = Array(8).fill(0);
    for (const [d, s] of S.moods) if (inYear(d)) counts[s]++;
    const top = counts.lastIndexOf(Math.max(...counts));
    const months = MONTHS.map((name, m) => ({ name, n: monthData(year, m).activity })).sort((a, b) => b.n - a.n);
    return {
      photos, any: entries.length || months[0].n || counts[top],
      html: `<div class="stats">${stat(entries.length, entries.length === 1 ? 'memory' : 'memories')}${stat(photos.length, photos.length === 1 ? 'photo' : 'photos')}
        ${streaks[0] && streaks[0].n ? stat(plural(streaks[0].n, 'day'), `longest streak, ${esc(streaks[0].h.emoji)} ${esc(streaks[0].h.name)}`) : ''}
        ${counts[top] ? stat(MOODS[top].join(' '), 'most common mood') : ''}
        ${months[0].n ? stat(months[0].name, 'best month: most memories and check-ins') : ''}</div>`,
    };
  }

  function moodChart(year) {
    const days = [];
    for (let d = mk(year, 0, 1); d <= mk(year, 11, 31); d = addDays(d, 1)) days.push(d);
    const pts = days.map((d, i) => ({ d, i, s: S.moods.get(d) })).filter((p) => p.s);
    if (!pts.length) return empty('🌤️', 'Pick a mood on Today and your chart will start growing.');
    const W = Math.max(280, Math.min(1004, $('#view').clientWidth - 38)), H = 250, L = 28, B = 24, T = 12;
    const x = (i) => L + 6 + (i / (days.length - 1)) * (W - L - 12), y = (s) => T + ((7 - s) / 6) * (H - T - B);
    // The line only joins neighbouring days, so gaps stay visible as gaps.
    const path = pts.map((p, k) => `${k && pts[k - 1].i === p.i - 1 ? 'L' : 'M'}${x(p.i).toFixed(1)} ${y(p.s).toFixed(1)}`).join('');
    const r = pts.length > 120 ? 2 : 4;
    const rows = MONTHS.map((name, m) => {
      const own = pts.filter((p) => p.d.startsWith(monthKey(year, m)));
      return own.length ? `<tr><td>${name}</td><td>${(sum(own, (p) => p.s) / own.length).toFixed(1)}</td><td>${own.length}</td></tr>` : '';
    }).join('');
    return `<div class="chart" id="chart" data-points="${pts.map((p) => `${x(p.i).toFixed(1)},${p.d},${p.s}`).join(';')}">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily mood in ${year}">
        ${MOODS.map((m, s) => m && `<line x1="${L}" x2="${W}" y1="${y(s)}" y2="${y(s)}" stroke="#F5D3DE"/><text x="2" y="${y(s) + 5}" style="font-size:15px">${m[0]}</text>`).slice(1).join('')}
        ${MONTHS.map((name, m) => `<text x="${x(days.indexOf(mk(year, m, 1)))}" y="${H - 5}">${W < 480 ? name[0] : name.slice(0, 3)}</text>`).join('')}
        <path d="${path}" fill="none" stroke="#C8102E" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        ${pts.map((p) => `<circle cx="${x(p.i).toFixed(1)}" cy="${y(p.s).toFixed(1)}" r="${r}" fill="#C8102E" stroke="#FFF8F2" stroke-width="${r > 2 ? 1.5 : 0}"/>`).join('')}
        <line id="cross" y1="${T}" y2="${H - B}" stroke="#4A2C3B" stroke-dasharray="3 3" visibility="hidden"/>
      </svg><div class="tip" hidden></div></div>
      <details><summary>See it as a table</summary><table><tr><th>Month</th><th>Average, out of 7</th><th>Days</th></tr>${rows}</table></details>`;
  }

  function viewInsights() {
    if (UI.filter !== 'all' && !habit(UI.filter)) UI.filter = 'all';
    const chips = `<div class="chips"><button class="chip" data-act="filter" data-id="all" data-k="fall" aria-pressed="${UI.filter === 'all'}">All</button>${S.habits.map((h) =>
      `<button class="chip" data-act="filter" data-id="${esc(h.id)}" data-k="f${esc(h.id)}" aria-pressed="${UI.filter === h.id}">${esc(h.emoji)} ${esc(h.name)}</button>`).join('')}</div>`;
    const top = chips + pager('year', UI.year);
    if (UI.filter !== 'all') return top + trackerPanels(habit(UI.filter), UI.year);
    const w = wrapped(UI.year);
    return `${top}
      ${recapCard(UI.year)}
      <section class="card bow"><h2>${UI.year} Wrapped</h2>
        ${w.any ? w.html : empty('🎁', `Your ${UI.year} story has not started yet.`)}
        <div class="foot">${w.photos.length ? '<button class="btn" data-act="slideshow">▶ Photo slideshow</button>' : ''}
        ${w.any ? '<button class="btn main" data-act="print">🖨️ Print memory book</button>' : ''}</div></section>
      <section class="card"><h2>Mood through ${UI.year}</h2>${moodChart(UI.year)}</section>`;
  }

  // ================= Settings =================
  function viewSettings() {
    const pin = !!S.settings.pin_hash, last = lastBackup();
    return `<h2>Settings</h2><div class="duo">
      <section class="card bow"><h2>Backup</h2>
        <p>${cloud ? 'Your memories are saved in your account. A monthly backup is still wise, in case anything happens to it. You get one ZIP file with all your photos and pages. The ZIP is not locked, so keep it private.' : 'Your memories live only in this browser on this device. Clearing browser data erases them, so download a backup every month.'}</p>
        <p class="muted" style="margin-top:8px">Last backup: ${last ? short(last) : 'never'}</p>
        <div class="foot"><button class="btn" data-act="pick-restore">Restore a backup</button>
        <button class="btn main" data-act="backup">${cloud ? 'Download everything' : 'Download backup'}</button></div></section>
      <section class="card cherry"><h2>PIN lock</h2>
        <p>${pin ? 'Your PIN is on.' : 'Ask for a PIN each time the app opens.'} This stops casual peeking. It does not encrypt your data, so someone with technical skills and this device could still read it.</p>
        <div class="foot">${pin ? '<button class="btn danger" data-act="pin-form" data-mode="remove">Remove PIN</button><button class="btn" data-act="pin-form" data-mode="change">Change PIN</button><button class="btn main" data-act="lock-now">Lock now</button>'
          : '<button class="btn main" data-act="pin-form" data-mode="set">Set a PIN</button>'}</div></section>
      ${cloud ? `<section class="card"><h2>Account</h2><p style="overflow-wrap:anywhere">Logged in as <b>${esc(cloud.email)}</b></p>
        <p style="margin-top:10px">🔒 Your words and photos are locked with your passphrase before they leave this device. The person who runs this app cannot read or see them.</p>
        <p class="muted" style="margin-top:6px">They can see your email address, the dates of your pages, your moods, weekly goals and ticks (not what the trackers are called), and how many photos you have.</p>
        <div class="foot"><button class="btn" data-act="vault" data-mode="change">Change passphrase</button><button class="btn danger" data-act="wipe">Delete my account data</button><button class="btn" data-act="logout">Log out</button></div></section>` : ''}
      ${cloud ? spaceCard() : ''}
      <section class="card unicorn"><h2>Theme</h2><p>Pink scrapbook, with bows, cherries and one very small unicorn.</p></section>
    </div>`;
  }

  function spaceCard() {
    const top = photosOf(S.entries).sort((a, b) => b.p.bytes - a.p.bytes).slice(0, 10);
    return `<section class="card"><h2>Photo space</h2>${usageBar() || '<p class="muted">Your storage use could not be read just now.</p>'}
      <div class="section"><h3>Largest photos</h3>${top.map(({ p, e }) => `<div class="tracker">
        <button data-act="photo" data-id="${esc(e.id)}" data-n="${e.photos.indexOf(p)}" aria-label="Open photo from ${short(e.date)}"><img class="mini" ${thumb(p)} alt="" loading="lazy"></button>
        <div class="info"><b>${esc(e.title || 'Untitled page')}</b><br><span class="muted">${short(e.date)}, ${p.bytes < 1048576 ? `${Math.max(1, Math.round(p.bytes / 1024))} KB` : mb(p.bytes)}</span></div>
        <button class="btn tiny danger" data-act="photo-delete" data-id="${esc(e.id)}" data-path="${esc(p.path)}" aria-label="Delete photo from ${short(e.date)}">Delete</button></div>`).join('') || '<p class="muted">No photos yet.</p>'}</div></section>`;
  }

  // ================= dialogs =================
  const modal = $('#modal');
  const head = (title) => `<div class="head"><h2>${title}</h2><button type="button" class="icon" data-act="close" aria-label="Close">✕</button></div>`;

  function openModal(state) {
    stopSlides();
    UI.modal = state;
    drawModal();
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }
  function drawModal() {
    if (UI.modal) keepFocus(modal, () => { modal.innerHTML = DIALOGS[UI.modal.type](UI.modal); });
  }
  function shutModal() {
    stopSlides();
    const back = UI.modal && UI.modal.back;
    UI.modal = null;
    if (back && (back.type !== 'entry' || entry(back.id))) return openModal(back);
    modal.close();
    modal.innerHTML = '';
  }
  async function closeModal() {
    if (UI.modal && UI.modal.busy) return; // an import or backup is running
    if (UI.modal && UI.modal.dirty && !(await ask('Close without saving? Your changes to this page will be lost.', 'Discard changes'))) return;
    shutModal();
  }

  const DIALOGS = {
    progress: ({ title, at, of, stop, stopping }) => `<h2>${title}</h2><p class="muted" role="status" style="margin:10px 0">${of ? `${at} of ${of}` : 'Getting ready…'}. Please keep this page open.</p>
      <progress ${of ? `value="${at}" max="${of}"` : ''}></progress>
      ${stop ? `<div class="foot"><button class="btn" data-act="stop-job" data-k="stop" ${stopping ? 'disabled' : ''}>${stopping ? 'Stopping…' : 'Cancel'}</button></div>` : ''}`,

    day({ date }) {
      const future = date > today(), list = entriesOn(date);
      return `${head(nice(date))}
        ${future ? '<p class="muted">This day has not happened yet. Moods and check-ins open when it arrives, but you can already write on it.</p>'
          : `${moodPicker(date)}<div class="section"><h3>Trackers</h3>${S.habits.map((h) => {
            const on = done(h.id, date);
            return `<div class="tracker"><button class="tick" data-act="check" data-id="${esc(h.id)}" data-date="${date}" data-k="mtick${esc(h.id)}" aria-pressed="${on}" aria-label="${esc(h.name)} done">${on ? '✓' : esc(h.emoji)}</button>
              <div class="info"><button class="link name" data-act="habit" data-id="${esc(h.id)}">${esc(h.emoji)} ${esc(h.name)}</button></div></div>`;
          }).join('') || '<p class="muted">Add a tracker from the Today tab.</p>'}</div>`}
        <div class="section"><h3>Memories</h3>${list.length ? pages(list) : '<p class="muted">No memories on this day.</p>'}</div>
        <div class="foot"><button class="btn main" data-act="write" data-date="${date}">Write on this day</button></div>`;
    },

    entry({ id }) {
      const e = entry(id);
      return `${head(esc(e.title || 'Untitled page'))}<p class="muted">${nice(e.date)}</p>
        ${e.body ? `<div class="prose">${esc(e.body)}</div>` : '<br>'}
        ${gallery(e.photos.map((p) => ({ p, e })))}
        ${e.tags.length ? `<div class="section">${tagChips(e.tags)}</div>` : ''}
        <div class="foot"><button class="btn danger" data-act="entry-delete" data-id="${esc(id)}">Delete</button>
          <button class="btn" data-act="fav" data-id="${esc(id)}" data-k="mfav">${e.favorite ? '★ Favorite' : '☆ Add to favorites'}</button>
          <button class="btn main" data-act="write" data-id="${esc(id)}">Edit</button></div>`;
    },

    editor({ draft, isNew }) {
      return `<form data-form="entry">${head(isNew ? 'New blank page' : 'Edit page')}
        <label class="field">Date<input type="date" name="date" required value="${draft.date}"></label>
        <label class="field">Title<input name="title" maxlength="120" autocomplete="off" value="${esc(draft.title)}"></label>
        <label class="field">Your memory<textarea name="body" maxlength="100000">${esc(draft.body)}</textarea></label>
        <label class="field">Tags <small>separate with commas</small><input name="tags" autocomplete="off" placeholder="family, travel" value="${esc(draft.tags.join(', '))}"></label>
        <button type="button" class="btn tiny" data-act="pick-photos">📷 Add photos</button> <small class="muted">up to ${MAX_PHOTOS}</small>
        <input type="file" id="photos" accept="image/*" multiple hidden>
        <span class="muted" id="busy" role="status"></span>
        <div class="thumbs" id="thumbs">${thumbs(draft)}</div>
        <div id="space">${usageBar(unsaved(draft))}</div>
        <label class="row"><input type="checkbox" name="favorite" ${draft.favorite ? 'checked' : ''}> <b>★ Favorite</b></label>
        <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn main" id="save">Save page</button></div></form>`;
    },

    habit({ h, isNew }) {
      return `<form data-form="habit">${head(isNew ? 'New tracker' : 'Edit tracker')}
        <label class="field">Name<input name="name" required maxlength="40" autocomplete="off" placeholder="Read" value="${esc(h.name)}"></label>
        <label class="field">Emoji<input name="emoji" required maxlength="16" autocomplete="off" value="${esc(h.emoji)}"></label>
        <div class="emojis">${EMOJIS.map((e) => `<button type="button" data-act="emoji" data-e="${e}" aria-label="Use ${e}">${e}</button>`).join('')}</div>
        <label class="field">Weekly goal: <output id="goal-text">${plural(h.weekly_goal, 'day')}</output><input type="range" name="goal" min="1" max="7" value="${h.weekly_goal}"></label>
        <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn main">Save tracker</button></div></form>`;
    },

    pin({ mode }) {
      const input = (name, label) => `<label class="field">${label}<input name="${name}" type="password" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" required autocomplete="off" title="4 to 6 digits"></label>`;
      return `<form data-form="pin">${head({ set: 'Set a PIN', change: 'Change PIN', remove: 'Remove PIN' }[mode])}
        ${mode !== 'set' ? input('old', 'Current PIN') : ''}
        ${mode !== 'remove' ? input('pin', 'New PIN, 4 to 6 digits') + input('again', 'New PIN again') + '<p class="muted">There is no reset email. If you forget it, the README explains how to clear it on this device.</p>' : ''}
        <p class="error" role="alert"></p>
        <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn main">${mode === 'remove' ? 'Remove PIN' : 'Save PIN'}</button></div></form>`;
    },

    slides(m) {
      const { p, e } = m.photos[m.at], many = m.photos.length > 1;
      return `<div class="slide">${head(esc(e.title || 'Untitled page'))}<img ${full(p)} alt="Photo from ${short(e.date)}">
        <p class="muted">${short(e.date)}${many ? `, ${m.at + 1} of ${m.photos.length}` : ''}</p>
        ${many ? `<div class="pager" style="margin-top:10px"><button class="btn" data-act="slide" data-n="-1" data-k="s-">◀ Prev</button>
        <button class="btn" data-act="autoplay" data-k="auto">${m.timer ? '⏸ Pause' : '▶ Play'}</button>
        <button class="btn" data-act="slide" data-n="1" data-k="s+">Next ▶</button></div>` : ''}</div>`;
    },
  };

  const thumbs = (draft) => draft.photos.map((p, i) => `<div><img ${thumb(p)} alt="Photo ${i + 1}"><button type="button" data-act="photo-remove" data-n="${i}" aria-label="Remove photo ${i + 1}">✕</button></div>`).join('');

  function drawPhotos(draft) {
    $('#thumbs').innerHTML = thumbs(draft);
    $('#space').innerHTML = usageBar(unsaved(draft));
  }

  function moveSlide(n) {
    const m = UI.modal;
    m.at = (m.at + n + m.photos.length) % m.photos.length;
    drawModal();
  }
  function stopSlides() {
    if (UI.modal && UI.modal.timer) { clearInterval(UI.modal.timer); UI.modal.timer = null; }
  }

  let answer = null;
  function ask(text, yes, no = 'Cancel') {
    const box = $('#confirm');
    box.innerHTML = `<p><b>${esc(text)}</b></p><div class="foot"><button class="btn" data-act="answer" data-v="" autofocus>${esc(no)}</button><button class="btn main" data-act="answer" data-v="1">${esc(yes)}</button></div>`;
    box.showModal();
    return new Promise((res) => { answer = (v) => { answer = null; box.close(); res(v); }; });
  }

  let toastTimer;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    // A popover sits above open dialogs; hiding first moves it back to the top.
    if (t.showPopover) { if (t.matches(':popover-open')) t.hidePopover(); t.showPopover(); }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (t.hidePopover && t.matches(':popover-open')) t.hidePopover(); t.textContent = ''; }, 3500);
  }

  // ================= drawing =================
  const VIEWS = { today: viewToday, journal: viewJournal, year: viewYear, insights: viewInsights, settings: viewSettings };

  function keepFocus(root, drawIt) {
    const a = document.activeElement, k = a && root.contains(a) ? a.dataset.k : null;
    drawIt();
    const el = k && [...root.querySelectorAll('[data-k]')].find((x) => x.dataset.k === k);
    if (el) el.focus({ preventScroll: true });
  }

  function subtitle() {
    const t = today(), y = Number(t.slice(0, 4));
    const count = (a, b) => Math.round((Date.UTC(...split(b)) - Date.UTC(...split(a))) / 864e5);
    const split = (s) => { const [Y, M, D] = s.split('-').map(Number); return [Y, M - 1, D]; };
    const when = y < BOOK_YEAR ? `${plural(count(t, mk(BOOK_YEAR, 0, 1)), 'day')} until ${BOOK_YEAR}` : `Day ${count(mk(y, 0, 1), t) + 1} of ${y}`;
    return `${plural(S.entries.length, 'memory', 'memories')} · ${plural(S.habits.length, 'tracker')} · ${when}`;
  }

  function render() {
    UI.drawnFor = today() + (new Date().getHours() >= 20);
    if (UI.status !== 'ready') {
      $('#subtitle').textContent = '';
      $('#view').innerHTML = UI.status === 'loading' ? '<div class="card skeleton" role="status" aria-label="Loading your memories"></div><div class="card skeleton"></div>'
        : `<div class="card">${empty('🌧️', esc(UI.problem))}<div class="foot"><button class="btn main" data-act="retry">Try again</button></div></div>`;
      return;
    }
    $('#subtitle').textContent = subtitle();
    for (const b of document.querySelectorAll('.tabs button')) {
      if (b.dataset.tab === UI.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
    const h = UI.habitId && habit(UI.habitId);
    const warning = Store.persistent ? '' : '<div class="card warn"><b>Nothing is being saved.</b> This browser is blocking storage, often because of private browsing. Open the app in a normal window before you write.</div>';
    keepFocus($('#view'), () => { $('#view').innerHTML = warning + (h ? viewHabit(h) : VIEWS[UI.tab]()); });
  }
  function refresh() {
    render();
    if (UI.modal && ['day', 'entry'].includes(UI.modal.type)) drawModal();
  }
  function go(tab, habitId = null) {
    UI.tab = tab;
    UI.habitId = habitId;
    render();
    window.scrollTo(0, 0);
  }

  // ================= actions =================
  const ACTIONS = {
    tab: (d) => go(d.tab),
    close: closeModal,
    answer: (d) => answer && answer(!!d.v),

    async mood(d) {
      const n = Number(d.n), score = S.moods.get(d.date) === n ? null : n; // tap again to clear
      const old = S.moods.get(d.date), put = (v) => { if (v) S.moods.set(d.date, v); else S.moods.delete(d.date); refresh(); };
      put(score); // show it at once, undo it if saving fails
      try { await Store.setMood(d.date, score); } catch (err) { put(old); throw err; }
    },
    async check(d) {
      const set = S.checks.get(d.id), on = !set.has(d.date);
      const put = (v) => { if (v) set.add(d.date); else set.delete(d.date); refresh(); };
      put(on);
      try { await Store.setCheck(d.id, d.date, on); } catch (err) { put(!on); throw err; }
      const badge = on && BADGES.find((b) => b[0] === set.size);
      if (badge) toast(`${badge[1]} New badge: ${badge[2]}, ${badge[0]} days of ${habit(d.id).name}!`);
    },

    // trackers
    habit(d) {
      if (UI.modal) { UI.modal = null; modal.close(); }
      UI.back = UI.tab;
      go(UI.tab, d.id);
    },
    'habit-back': () => go(UI.back || 'today'),
    'habit-form'(d) {
      const old = d.id && habit(d.id);
      openModal({ type: 'habit', isNew: !old, h: old || { id: newId(), name: '', emoji: '📚', weekly_goal: 5, created_at: new Date().toISOString() } });
    },
    emoji: (d) => { $('[name=emoji]', modal).value = d.e; },
    async 'habit-delete'(d) {
      const h = habit(d.id);
      if (!(await ask(`Delete "${h.name}" and its ${plural(S.checks.get(h.id).size, 'check-in')}? Journal pages stay. This cannot be undone.`, 'Delete tracker'))) return;
      await Store.deleteHabit(h.id);
      S.habits = S.habits.filter((x) => x !== h);
      S.checks.delete(h.id);
      go(UI.back || 'today');
      toast('Tracker deleted');
    },

    // journal
    entry: (d) => openModal({ type: 'entry', id: d.id, back: UI.modal && UI.modal.type === 'day' ? UI.modal : null }),
    write(d) {
      const old = d.id && entry(d.id);
      const draft = old ? { ...old, tags: [...old.tags], photos: [...old.photos] }
        : { id: newId(), date: d.date, title: '', body: '', tags: [], favorite: false, photos: [], created_at: new Date().toISOString() };
      openModal({ type: 'editor', draft, isNew: !old, back: UI.modal });
    },
    'pick-photos': () => $('#photos').click(),
    'photo-remove'(d) {
      const m = UI.modal;
      m.draft.photos.splice(Number(d.n), 1);
      m.dirty = true;
      drawPhotos(m.draft);
    },
    async 'photo-delete'(d) {
      const e = entry(d.id);
      if (!(await ask(`Delete this photo from "${e.title || 'Untitled page'}"? The page itself stays. This cannot be undone.`, 'Delete photo'))) return;
      const stored = await Store.saveEntry({ ...e, photos: e.photos.filter((p) => p.path !== d.path) });
      S.entries = S.entries.map((x) => (x.id === stored.id ? stored : x));
      index();
      refresh();
      toast('Photo deleted');
    },
    async fav(d) {
      const e = entry(d.id), next = { ...e, favorite: !e.favorite };
      const stored = await Store.saveEntry(next);
      S.entries = S.entries.map((x) => (x.id === stored.id ? stored : x));
      index();
      refresh();
    },
    async 'entry-delete'(d) {
      const e = entry(d.id);
      if (!(await ask(`Delete "${e.title || 'Untitled page'}"${e.photos.length ? ` and its ${plural(e.photos.length, 'photo')}` : ''}? This cannot be undone.`, 'Delete page'))) return;
      await Store.deleteEntry(e.id);
      S.entries = S.entries.filter((x) => x !== e);
      index();
      shutModal();
      refresh();
      toast('Page deleted');
    },
    favs: () => { UI.favs = !UI.favs; render(); },
    tag(d) {
      const same = UI.tab === 'journal' && !UI.habitId && UI.tag === d.tag;
      if (UI.modal) { UI.modal = null; modal.close(); }
      UI.tag = same ? '' : d.tag;
      if (UI.tab === 'journal' && !UI.habitId) render(); else go('journal');
    },

    // year and insights
    day: (d) => openModal({ type: 'day', date: d.date }),
    year: (d) => { UI.year += Number(d.n); render(); },
    month: (d) => { UI.month = Math.min(11, Math.max(0, UI.month + Number(d.n))); render(); },
    filter: (d) => { UI.filter = d.id; render(); },
    photo(d) {
      const e = entry(d.id);
      openModal({ type: 'slides', photos: e.photos.map((p) => ({ p, e })), at: Number(d.n), back: UI.modal });
    },
    slideshow: () => openModal({ type: 'slides', photos: wrapped(UI.year).photos.reverse(), at: 0 }),
    slide: (d) => moveSlide(Number(d.n)),
    autoplay() {
      const m = UI.modal;
      if (m.timer) stopSlides(); else m.timer = setInterval(() => moveSlide(1), 3000);
      drawModal();
    },
    print: printBook,

    // settings
    async backup() {
      let file, missing = 0;
      if (cloud) {
        ({ blob: file, missing } = await withProgress('Collecting your photos', async (progress, signal) => ZipBackup.make({
          data: await Store.getAll(), getPhoto: Store.photoBlob, progress, signal,
          askRetry: (n) => ask(`${plural(n, 'photo')} could not be downloaded. Try again?`, 'Try again', 'Save without'),
        }), 'Backup cancelled. Nothing was downloaded.'));
      } else {
        file = new Blob([JSON.stringify(await Store.exportAll())], { type: 'application/json' });
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = `my2027-backup-${today()}.${cloud ? 'zip' : 'json'}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      if (missing) return toast(`Backup downloaded without ${plural(missing, 'photo')}. Please make another one later.`);
      await saveSettings({ last_backup: today() });
      if (cloud) await cloud.setLastBackup(today()).catch((err) => console.warn('Backup date not shared:', err));
      render();
      toast('Backup downloaded. Keep it somewhere safe.');
    },
    async 'backup-later'() { await saveSettings({ backup_snooze: addDays(today(), 7) }); render(); },
    'stop-job'() { const m = UI.modal; if (m && m.stop) { m.stopping = true; drawModal(); m.stop(); } },
    'pick-restore': () => $('#restore').click(),
    'import-local': async () => { await bringIn(await LocalStore.exportAll()); },
    'offer-no': () => { closeOffer(); render(); },
    logout: () => cloud.logOut(),
    vault: (d) => showVault(d.mode),
    'vault-back': () => openBook(),
    async 'lock-old'() {
      if (!(await ask('Lock your older pages, trackers and photos now? If you have not downloaded a backup yet, do that first.', 'Lock them'))) return;
      try {
        await withProgress('Locking your memories', (progress, signal) => Store.lockOld(progress, signal), 'Stopped. What was done so far is locked. You can continue any time.');
        toast('Done. All your words and photos are locked. 🔒');
      } finally {
        await load();
        refresh();
      }
    },
    async 'copy-code'() { await navigator.clipboard.writeText($('.code').textContent); toast('Copied. Paste it somewhere safe.'); },
    'save-code'() {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([`My 2027 recovery code\r\n\r\n${$('.code').textContent}\r\n\r\nAccount: ${cloud.email}\r\nIt opens your memories if you forget your passphrase. Keep it private.\r\n`], { type: 'text/plain' }));
      a.download = 'my2027-recovery-code.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    },
    async wipe() {
      if (!(await ask('Delete every memory, photo, mood and tracker in your account? Download a backup first if you might want them.', 'Continue'))) return;
      if (!(await ask('Last check: this deletes everything in your account on all your devices, and it cannot be undone.', 'Delete everything'))) return;
      await withProgress('Deleting your data', () => cloud.wipe());
      await openBook();
      toast('Everything in your account was deleted. Your login still works.');
    },
    retry: () => boot(),
    auth: (d) => showAuth(d.mode),
    google: () => cloud.withGoogle(),
    'pin-form': (d) => openModal({ type: 'pin', mode: d.mode }),
    'lock-now': () => location.reload(),
  };

  async function saveSettings(change) {
    const next = { ...S.settings, ...change };
    await Store.saveSettings(next);
    S.settings = next;
  }

  // ================= forms =================
  const FORMS = {
    async entry(f) {
      const m = UI.modal, tags = f.tags.value.split(',').map((t) => t.trim().replace(/^#+/, '').toLowerCase().slice(0, 30)).filter(Boolean);
      const e = { ...m.draft, date: f.date.value, title: f.title.value.trim(), body: f.body.value.trim(), tags: [...new Set(tags)], favorite: f.favorite.checked, updated_at: new Date().toISOString() };
      if (!e.title && !e.body && !e.photos.length) return toast('Add a title, some words or a photo first.');
      $('#busy').textContent = 'Saving…';
      let stored;
      try { stored = await Store.saveEntry(e); } finally { if (UI.modal === m) $('#busy').textContent = ''; }
      S.entries = [...S.entries.filter((x) => x.id !== stored.id), stored];
      index();
      if (UI.modal === m) shutModal();
      refresh();
      toast('Page saved 🎀');
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    },
    async habit(f) {
      const h = { ...UI.modal.h, name: f.name.value.trim(), emoji: f.emoji.value.trim(), weekly_goal: Number(f.goal.value) };
      if (!h.name || !h.emoji) return toast('A tracker needs a name and an emoji.');
      await Store.saveHabit(h);
      const i = S.habits.findIndex((x) => x.id === h.id);
      if (i < 0) { S.habits.push(h); S.checks.set(h.id, new Set()); } else S.habits[i] = h;
      shutModal();
      refresh();
    },
    async pin(f, form) {
      const { mode } = UI.modal, fail = (t) => { $('.error', form).textContent = t; };
      if (mode !== 'set' && !(await checkPin(f.old.value))) return fail('That is not your current PIN.');
      if (mode !== 'remove' && f.pin.value !== f.again.value) return fail('The two new PINs do not match.');
      await saveSettings({ pin_hash: mode === 'remove' ? null : await hashPin(f.pin.value) });
      shutModal();
      render();
      toast(mode === 'remove' ? 'PIN removed' : 'PIN saved');
    },
    async unlock(f, form) {
      if (await checkPin(f.pin.value)) return openBook();
      f.pin.value = '';
      $('.error', form).textContent = 'That PIN did not match.';
    },
  };

  // ================= logging in =================
  const GOOGLE = `<p class="or"><span>or</span></p><button type="button" class="btn google" data-act="google">
    <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
    Continue with Google</button>`;
  function showAuth(mode, note = '') {
    const text = { login: ['Welcome back', 'Log in'], signup: ['Start your book', 'Create account'], forgot: ['Forgot your password?', 'Email me a link'], reset: ['Choose a new password', 'Save password'] }[mode];
    const link = (to, label) => `<button type="button" class="link" data-act="auth" data-mode="${to}">${label}</button>`;
    $('#app').hidden = true;
    $('#auth').innerHTML = `<form class="card bow" data-form="auth" data-mode="${mode}"><h1 class="logo">My 2027</h1><h2>${text[0]}</h2>
      ${note ? `<p class="card banner" role="status" style="margin:12px 0">${esc(note)}</p>` : '<br>'}
      ${mode !== 'reset' ? '<label class="field">Email<input name="email" type="email" required autocomplete="email"></label>' : ''}
      ${mode !== 'forgot' ? `<label class="field">Password${mode === 'login' ? '' : ' <small>8 characters or more</small>'}<input name="password" type="password" required ${mode === 'login' ? 'autocomplete="current-password"' : 'minlength="8" autocomplete="new-password"'}></label>` : ''}
      <p class="error" role="alert"></p><button class="btn main">${text[1]}</button>
      <div class="links">${mode === 'login' ? link('signup', 'Create an account') + link('forgot', 'Forgot password?') : mode === 'reset' ? '' : link('login', 'I already have an account')}</div></form>`;
    $('#auth').hidden = false;
    $('#auth input').focus();
    if (mode === 'login' || mode === 'signup') {
      const links = $('#auth .links');
      cloud.googleReady().then((on) => { if (on && links.isConnected) links.insertAdjacentHTML('beforebegin', GOOGLE); });
    }
  }

  FORMS.auth = async (f, form) => {
    const email = f.email && f.email.value.trim(), password = f.password && f.password.value;
    $('.error', form).textContent = '';
    try {
      if (form.dataset.mode === 'login') await cloud.logIn(email, password);
      if (form.dataset.mode === 'reset') await cloud.newPassword(password);
      if (form.dataset.mode === 'forgot') {
        await cloud.forgot(email);
        return showAuth('login', 'If that email has an account, a link is on its way. Check your spam folder too.');
      }
      if (form.dataset.mode === 'signup' && !(await cloud.signUp(email, password))) {
        return showAuth('login', 'Almost there! Open the email we sent you, click the link, then log in here.');
      }
    } catch (err) {
      $('.error', form).textContent = err.message;
      return;
    }
    await openBook();
  };

  // ================= passphrase =================
  function gate(html, form) {
    if (UI.modal) { UI.modal = null; modal.close(); }
    $('#app').hidden = true;
    $('#auth').innerHTML = `<form class="card bow" data-form="${form}"><h1 class="logo">My 2027</h1>${html}</form>`;
    $('#auth').hidden = false;
    window.scrollTo(0, 0);
    const first = $('#auth input');
    if (first) first.focus();
  }

  function showVault(mode) {
    const old = (name, label) => `<label class="field">${label}<input name="${name}" type="${name === 'code' ? 'text' : 'password'}" required autocomplete="off" autocapitalize="none" spellcheck="false"></label>`;
    const fresh = `<label class="field">New passphrase <small>12 characters or more</small><input name="pass" type="password" required minlength="12" autocomplete="off"></label>
      <label class="field">The same again<input name="again" type="password" required autocomplete="off"></label>`;
    const link = (act, label) => `<button type="button" class="link" ${act}>${label}</button>`;
    const part = {
      new: ['Lock your diary 🔒', '<p>Choose a passphrase that only you know. It locks your words and photos, so even the person who runs this app cannot read them. Four or five random words work well. Do not reuse your login password.</p>' + fresh, 'Continue', link('data-act="logout"', 'Log out')],
      unlock: ['Enter your passphrase', '<p>This device needs it once to open your memories. It is not your login password.</p>' + old('current', 'Passphrase'), 'Open my diary', link('data-act="vault" data-mode="recover"', 'Forgot it?') + link('data-act="logout"', 'Log out')],
      recover: ['Use your recovery code', '<p>Enter the code you saved when you chose your passphrase, then choose a new one.</p>' + old('code', 'Recovery code') + fresh, 'Continue', link('data-act="vault" data-mode="unlock"', 'Back') + link('data-act="wipe"', 'I lost both')],
      change: ['Change your passphrase', old('current', 'Current passphrase') + fresh, 'Continue', link('data-act="vault-back"', 'Back')],
    }[mode];
    gate(`<h2>${part[0]}</h2><br>${part[1]}<p class="error" role="alert"></p><button class="btn main">${part[2]}</button><div class="links">${part[3]}</div>`, 'vault');
    $('#auth form').dataset.mode = mode;
  }

  let pending = null; // a new passphrase that is saved once the recovery code is
  function showCode(next) {
    pending = next;
    gate(`<h2>Save your recovery code</h2><br><p>If you forget your passphrase, this code is the <b>only</b> way back in. Nobody can reset it for you. Any older code stops working.</p>
      <p class="code">${esc(next.code)}</p>
      <div class="row"><button type="button" class="btn tiny" data-act="copy-code">Copy</button><button type="button" class="btn tiny" data-act="save-code">Save as a file</button></div>
      <label class="row"><input type="checkbox" required> <b>I saved it somewhere safe, not only on this device</b></label>
      <p class="error" role="alert"></p><button class="btn main">Finish</button>`, 'code');
  }

  FORMS.vault = async (f, form) => {
    const { mode } = form.dataset, fail = (t) => { $('.error', form).textContent = t; };
    fail('');
    if (f.pass && f.pass.value.trim().length < 12) return fail('Please use at least 12 characters.');
    if (f.pass && f.pass.value !== f.again.value) return fail('The two new passphrases do not match.');
    if (mode === 'unlock') return (await cloud.unlock(f.current.value)) ? openBook() : fail('That passphrase did not fit.');
    const next = mode === 'new' ? await cloud.newVault(f.pass.value)
      : await cloud.changePassphrase(mode === 'recover' ? 'recovery' : 'passphrase', (f.code || f.current).value, f.pass.value);
    if (!next) return fail(mode === 'recover' ? 'That recovery code did not fit.' : 'That is not your current passphrase.');
    showCode(next);
  };
  FORMS.code = async (f, form) => {
    try { await pending.save(); } catch (err) { $('.error', form).textContent = err.message; return; }
    pending = null;
    await openBook();
    toast('Your diary is locked with your passphrase. 🔒');
  };

  // ================= PIN =================
  async function hashPin(pin, salt = newId(), kind = crypto.subtle ? 'sha256' : 'simple') {
    const text = salt + ':' + pin;
    let hex;
    if (kind === 'sha256') {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } else {
      let h = 2166136261;
      for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
      hex = (h >>> 0).toString(16);
    }
    return [kind, salt, hex].join('$');
  }
  async function checkPin(pin) {
    const [kind, salt] = S.settings.pin_hash.split('$');
    return (await hashPin(pin, salt, kind)) === S.settings.pin_hash;
  }
  // Forgotten PIN: open the browser console (F12) and run My2027.resetPin()
  window.My2027 = { resetPin: async () => { await saveSettings({ pin_hash: null }); location.reload(); } };

  // ================= printing =================
  async function printBook() {
    const year = UI.year, w = wrapped(year), inYear = S.entries.filter((e) => e.date.startsWith(year + '-'));
    const pics = (list) => `<div class="gallery">${list.map(({ p, e }) => `<div class="polaroid"><img ${full(p)} alt=""><em>${nice(e.date, { day: 'numeric', month: 'short' })}</em></div>`).join('')}</div>`;
    const months = MONTHS.map((name, m) => {
      const d = monthData(year, m);
      return d.activity || d.mood ? `<section><h2>${name}</h2>${statsFor(year, m, d)}${pics(d.photos)}</section>` : '';
    }).join('');
    const favs = inYear.filter((e) => e.favorite).reverse();
    toast('Getting your memory book ready…');
    $('#print').innerHTML = `<section class="cover"><div style="font-size:50pt">🎀</div><h1>My ${year}</h1><p>${plural(inYear.length, 'memory', 'memories')} and ${plural(w.photos.length, 'photo')}</p></section>${months}
      ${favs.length ? `<section><h2>Favorite pages</h2>${favs.map((e) => `<article><h3>${esc(e.title || 'Untitled page')}</h3><p class="muted">${nice(e.date)}</p><div class="prose">${esc(e.body)}</div>${pics(e.photos.map((p) => ({ p, e })))}</article>`).join('')}</section>` : ''}`;
    const hidden = [...$('#print').querySelectorAll('img[data-full]')];
    await Promise.all([1, 2, 3, 4].map(async () => { while (hidden.length) await reveal(hidden.shift()); }));
    await Promise.all([...$('#print').querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
    window.print();
  }

  // ================= events =================
  async function run(fn) {
    actions++;
    try {
      await fn();
    } catch (err) {
      if (err && err.name === 'AbortError') return toast(err.message); // you pressed Cancel
      console.error(err);
      toast(err && err.name === 'QuotaExceededError' ? 'This device is out of space, so that was not saved.' : (err && err.message) || 'Something went wrong. Please try again.');
    }
  }

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (el) return void run(() => ACTIONS[el.dataset.act](el.dataset));
    if (ev.target === modal) run(closeModal); // a click on the dark backdrop
  });

  document.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target, btn = $('.btn.main', f);
    if (btn.disabled) return;
    btn.disabled = true; // no double saves
    run(() => FORMS[f.dataset.form](f.elements, f)).finally(() => { btn.disabled = false; });
  });

  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'search') { UI.search = ev.target.value; $('#list').innerHTML = journalList(); }
    if (ev.target.name === 'goal') $('#goal-text').textContent = plural(Number(ev.target.value), 'day');
    if (UI.modal && UI.modal.type === 'editor' && ev.target.type !== 'file') UI.modal.dirty = true;
  });

  document.addEventListener('change', (ev) => {
    if (ev.target.id === 'photos') run(() => addPhotos(ev.target));
    if (ev.target.id === 'restore') run(() => restore(ev.target));
  });

  async function addPhotos(input) {
    const m = UI.modal, chosen = [...input.files], failed = [];
    const files = chosen.slice(0, Math.max(0, MAX_PHOTOS - m.draft.photos.length));
    input.value = '';
    $('#save').disabled = true;
    for (const [i, file] of files.entries()) {
      if (UI.modal !== m) return; // the page was closed meanwhile
      $('#busy').textContent = `Adding photos… ${i + 1} of ${files.length}`;
      try {
        m.draft.photos.push(await compress(file));
        m.dirty = true;
      } catch (err) {
        failed.push(file.name);
      }
      if (UI.modal === m) drawPhotos(m.draft);
    }
    if (UI.modal !== m) return;
    $('#busy').textContent = '';
    $('#save').disabled = false;
    const notes = [];
    if (failed.length) notes.push(`Could not open ${failed.join(', ')}. Try a JPG or PNG.`);
    if (files.length < chosen.length) notes.push(`A page holds up to ${MAX_PHOTOS} photos, so ${chosen.length - files.length} did not fit.`);
    if (notes.length) toast(notes.join(' '));
  }

  async function restore(input) {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const zipped = await file.slice(0, 2).text() === 'PK'; // how every ZIP begins
    let json, readPhoto;
    if (zipped) ({ json, readPhoto } = await ZipBackup.open(file));
    else try { json = JSON.parse(await file.text()); } catch (err) { throw new Error('This file does not look like a My 2027 backup.'); }
    Store.cleanBackup(json); // complain about a wrong file before asking anything
    if (!(await ask(cloud ? 'Add this backup to your account? Whatever is already there stays as it is.'
      : 'Add this backup to what is already here? Pages and trackers that exist in both will be replaced by the backup version.', 'Restore'))) return;
    await bringIn(json, readPhoto);
  }

  async function bringIn(json, readPhoto) {
    try {
      const n = cloud ? await withProgress('Bringing in your memories', (progress, signal) => Store.importAll(json, { progress, readPhoto, signal }),
        'Stopped. The pages that already arrived are saved. Restore the same file again to get the rest.') : await Store.importAll(json, { readPhoto });
      closeOffer();
      toast(`Added ${plural(n.entries, 'memory', 'memories')} and ${plural(n.habits, 'tracker')}.${n.lost ? ` ${plural(n.lost, 'photo')} could not be read.` : ''}`);
    } finally {
      await load(); // even after a failure, show what did arrive
      refresh();
    }
  }

  // Shows a progress box while job(progress, signal) runs. With a "stopped" text it gets a Cancel button.
  async function withProgress(title, job, stopped) {
    const ctrl = new AbortController();
    const m = { type: 'progress', title, at: 0, of: 0, busy: true, stop: stopped && (() => ctrl.abort(new DOMException(stopped, 'AbortError'))) };
    openModal(m);
    try {
      return await job((at, of) => { m.at = at; m.of = of; if (UI.modal === m) drawModal(); }, ctrl.signal);
    } finally {
      m.busy = false;
      if (UI.modal === m) shutModal();
    }
  }

  modal.addEventListener('cancel', (ev) => { ev.preventDefault(); run(closeModal); });
  $('#confirm').addEventListener('cancel', (ev) => { ev.preventDefault(); if (answer) answer(false); });
  // Browsers may close a dialog on a second Escape without asking us first.
  modal.addEventListener('close', () => {
    if (!UI.modal || modal.open) return;
    if (UI.modal.dirty || UI.modal.busy) { modal.showModal(); run(closeModal); } else { stopSlides(); UI.modal = null; }
  });
  $('#confirm').addEventListener('close', () => { if (answer && !$('#confirm').open) answer(false); });

  document.addEventListener('keydown', (ev) => {
    if (UI.modal && UI.modal.type === 'slides' && UI.modal.photos.length > 1) {
      if (ev.key === 'ArrowLeft') moveSlide(-1);
      if (ev.key === 'ArrowRight') moveSlide(1);
    }
  });

  // Mood chart: a crosshair snaps to the nearest logged day.
  document.addEventListener('pointermove', (ev) => {
    const chart = $('#chart');
    if (!chart) return;
    const tip = $('.tip', chart), cross = $('#cross');
    if (!chart.contains(ev.target)) { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); return; }
    const box = chart.getBoundingClientRect(), scale = $('svg', chart).viewBox.baseVal.width / box.width;
    const at = (ev.clientX - box.left) * scale;
    const [x, d, s] = chart.dataset.points.split(';').map((p) => p.split(',')).reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    tip.textContent = `${short(d)}: ${MOODS[s].join(' ')}`;
    tip.hidden = false;
    tip.style.left = Math.min(box.width - tip.offsetWidth / 2, Math.max(tip.offsetWidth / 2, x / scale)) + 'px';
  });

  window.addEventListener('beforeunload', (ev) => { if (UI.modal && (UI.modal.dirty || UI.modal.busy)) ev.preventDefault(); });

  let resizeTimer, lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastWidth) return; // phone keyboards only change the height
    lastWidth = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if ($('#chart')) render(); }, 150);
  });

  // Redraw when midnight or 8 PM passes while the app stays open.
  function tick() {
    if (!$('#app').hidden && UI.tab === 'today' && UI.drawnFor !== today() + (new Date().getHours() >= 20)) render();
  }
  // Cloud only: pick up changes from your other devices, and renew photo links before they expire.
  async function catchUp(minutes) {
    if (!cloud || UI.status !== 'ready' || UI.modal || $('#app').hidden || Date.now() - loadedAt < minutes * 60000) return;
    try { await load(true); if (!UI.modal) render(); } catch (err) { console.warn('Could not refresh:', err); }
  }
  setInterval(() => { tick(); catchUp(45); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); catchUp(5); } });

  // ================= start =================
  const offerKey = () => 'my2027-offer-' + cloud.userId;
  function closeOffer() {
    if (UI.offer) localStorage.setItem(offerKey(), 'done');
    UI.offer = null;
  }

  // Loads your data and shows the app. Login and PIN are already done by now.
  async function openBook() {
    for (const gate of ['#lock', '#auth']) { $(gate).hidden = true; $(gate).innerHTML = ''; }
    $('#app').hidden = false;
    UI.status = 'loading';
    render();
    try {
      if (cloud) {
        const state = await cloud.vaultState();
        if (state !== 'open') return showVault(state === 'new' ? 'new' : 'unlock');
      }
      await load();
      if (cloud && !S.entries.length && !S.habits.length && !localStorage.getItem(offerKey())) {
        UI.offer = { found: (await LocalStore.getAll()).entries.length };
      }
      UI.status = 'ready';
    } catch (err) {
      console.error(err);
      UI.status = 'problem';
      UI.problem = err.message;
    }
    render();
  }

  async function boot() {
    S.settings = await Store.getSettings();
    if (cloud) {
      $('#app').hidden = false;
      UI.status = 'loading';
      render();
      try {
        if (!(await cloud.init())) return showAuth('login', cloud.linkError);
      } catch (err) {
        console.error(err);
        UI.status = 'problem';
        UI.problem = err.message;
        return render();
      }
      if (cloud.recovering) return showAuth('reset');
      $('#app').hidden = true;
    }
    if (!S.settings.pin_hash) return openBook();
    $('#lock').innerHTML = `<form class="card bow" data-form="unlock"><h1 class="logo">My 2027</h1><label>Enter your PIN
      <input name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" required autofocus></label>
      <p class="error" role="alert"></p><button class="btn main">Unlock</button></form>`;
    $('#lock').hidden = false;
    $('#lock input').focus();
  }

  run(boot);

  // On the web only: home screen details, and a copy of the app's files for bad connections.
  if (/^http/.test(location.protocol)) {
    document.head.append(Object.assign(document.createElement('link'), { rel: 'manifest', href: 'manifest.json' }));
  }
  if ('serviceWorker' in navigator && /^http/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('No offline copy:', err));
  }
})();
