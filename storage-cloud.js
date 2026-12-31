/* My 2027 - storage-cloud.js. Created using Anthropic Claude.
 *
 * When config.js is filled in, this file replaces window.Store with a version that
 * has the same functions as storage.js but saves to Supabase, except that backups
 * are made by backup-zip.js instead of exportAll(). It also adds window.Cloud for
 * logging in and out. With an empty config.js it does nothing.
 *
 * Words and photos are locked on this device (vault.js) before they are sent. The server
 * sees: email, dates, moods, weekly goals, ticks, favorites, and how many photos and how big.
 *
 * The PIN stays on this device, in the local store. The "last backup" date is kept
 * with the account, so all your devices know about it.
 */
(function () {
  'use strict';

  const cfg = window.MY2027_CONFIG || {};
  const Local = window.Store;
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;

  // Pinned version plus a fingerprint: the browser refuses the file if it was altered.
  const SDK = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.js';
  const SDK_HASH = 'sha256-TsO36HseQcOxHmL/OloGa7jzXMGKnwbql+A+1YlSt4I=';
  const BUCKET = 'photos';
  const SIGN_FOR = 3600;               // photo links work for one hour...
  const RESIGN_AFTER = 40 * 60 * 1000; // ...so get fresh ones well before that
  const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

  let sb = null;
  let user = null;
  let google = null; // remembers the answer of googleReady()
  const links = new Map();  // photo path -> { url, at }
  const saved = new Map();  // entry id -> photos as they are stored right now
  let key = null;           // opens and locks this person's words and photos
  const unlocked = new Set(); // ids of pages and trackers saved before locking existed
  const photos = new Map(); // photo path -> the photo, for openPhoto()
  const shown = new Map();  // photo path -> an unlocked copy to show (the newest 120)
  let usage = null;         // { used, limit } in bytes, or null if it could not be read

  // The bar, the 8-photo limit and add_usage() are conveniences: they run on numbers the
  // browser sends, and someone technical could skip them. What really enforces the limit
  // is in supabase.sql: add_usage() refuses honest uploads that do not fit, and the upload
  // rule on the photos bucket adds up the real files, which nobody can talk around.
  async function count(fn, bytes) {
    const used = await ok(sb.rpc(fn, { bytes }));
    if (usage) usage.used = used;
  }
  async function readUsage() {
    try {
      const [rows, limit] = await Promise.all([all('profiles', 'used_bytes', 'user_id'), ok(sb.rpc('quota_bytes'))]);
      usage = { used: rows.length ? rows[0].used_bytes : 0, limit };
    } catch (err) {
      console.warn('Could not read the storage use:', err);
      usage = null;
    }
  }

  // ================= errors people can understand =================
  const SETUP = 'The database is not ready for locked memories yet. Run supabase-encryption.sql in the Supabase SQL Editor, then try again.';
  const FRIENDLY = {
    invalid_credentials: 'That email and password do not match.',
    email_not_confirmed: 'Please confirm your email first. Look for the message in your inbox or spam folder.',
    user_already_exists: 'There is already an account with this email. Try logging in.',
    email_exists: 'There is already an account with this email. Try logging in.',
    weak_password: 'That password is too easy to guess. Try a longer one.',
    same_password: 'That is already your password. Choose a new one.',
    over_email_send_rate_limit: 'Too many emails were sent just now. Please wait an hour and try again.',
    over_request_rate_limit: 'Too many tries. Please wait a few minutes.',
    email_address_invalid: 'That email address does not look right.',
    email_address_not_authorized: 'This app cannot send email to that address yet. Ask the person who runs it.',
    PGRST205: SETUP, PGRST204: SETUP, 42703: SETUP, '42P01': SETUP,
    signup_disabled: 'New sign-ups are turned off for this app.',
  };
  function explain(err) {
    const text = String((err && err.message) || err);
    let nice = FRIENDLY[err && err.code], offline = false;
    if (/quota_exceeded/.test(text)) nice = 'Your space is full. Download a backup and delete some old photos to continue.';
    else if (/failed to fetch|networkerror|load failed|network request/i.test(text)) { offline = true; nice = 'Could not reach the server, so nothing was saved or loaded. Check your internet and try again.'; }
    else if (/jwt|not logged in/i.test(text)) nice = 'Your login has expired. Please refresh the page and log in again.';
    const out = new Error(nice || text);
    out.cause = err;
    out.offline = offline;
    return out;
  }
  // Every Supabase call answers { data, error }. Turn errors into exceptions.
  async function ok(promise) {
    const { data, error } = await promise;
    if (error) throw explain(error);
    return data;
  }

  // Writes run one after another, so quick taps cannot overtake each other.
  let line = Promise.resolve();
  function serial(fn) {
    const job = line.then(fn);
    line = job.catch(() => {});
    return job;
  }

  // ================= reading =================
  // Supabase returns at most 1000 rows at a time, so keep asking until we have them all.
  async function all(table, columns, ...order) {
    const rows = [];
    for (;;) {
      let q = sb.from(table).select(columns, { count: 'exact' }).eq('user_id', user.id);
      for (const col of order) q = q.order(col);
      const { data, error, count } = await q.range(rows.length, rows.length + 999);
      if (error) throw explain(error);
      rows.push(...data);
      if (!data.length || rows.length >= count) return rows;
    }
  }

  async function sign(paths) {
    const due = paths.filter((p) => !links.has(p) || Date.now() - links.get(p).at > RESIGN_AFTER);
    for (let i = 0; i < due.length; i += 500) {
      try {
        const data = await ok(sb.storage.from(BUCKET).createSignedUrls(due.slice(i, i + 500), SIGN_FOR));
        for (const d of data) if (d.signedUrl) links.set(d.path, { url: d.signedUrl, at: Date.now() });
      } catch (err) {
        console.warn('Some photos could not be loaded:', err); // the words still show
      }
    }
  }

  // ================= photos =================
  function toBlob(dataUrl) {
    const [head, body] = dataUrl.split(',');
    return new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type: head.slice(5).split(';')[0] });
  }

  // Locks a photo and stores it. The photo is new (ref), or an old one that was never locked (path).
  async function upload(entryId, photo) {
    const picture = photo.ref ? toBlob(photo.ref) : await Store.photoBlob(photo);
    const path = `${user.id}/${entryId}/${crypto.randomUUID()}.bin`;
    const blob = new Blob([await Vault.sealBytes(needKey(), await picture.arrayBuffer(), path)], { type: 'application/octet-stream' });
    await count('add_usage', blob.size); // refuses when the space is full
    try {
      await ok(sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type, cacheControl: '31536000' }));
    } catch (err) {
      await count('sub_usage', blob.size).catch(() => {});
      // The storage rule has its own space check. Its refusal looks like this:
      if (/row-level security/i.test(err.message)) throw explain('quota_exceeded');
      throw err;
    }
    return { path, bytes: blob.size, enc: true, type: picture.type, ...(photo.thumb ? { thumb: photo.thumb } : {}) };
  }

  // Runs after the page itself is saved, so a hiccup here must not look like a failed save.
  async function discard(photos) {
    if (!photos.length) return;
    try {
      await ok(sb.storage.from(BUCKET).remove(photos.map((p) => p.path)));
      await count('sub_usage', photos.reduce((t, p) => t + p.bytes, 0));
    } catch (err) {
      console.warn('Some old photo files were left behind:', err);
    }
  }

  // ================= locking and unlocking =================
  function needKey() {
    if (!key) throw new Error('Your memories are locked. Refresh the page and enter your passphrase.');
    return key;
  }
  const BROKEN = 'This could not be unlocked, so it was left as it is.';

  async function openEntry({ secret, ...e }) {
    if (!secret) return e;
    try {
      const s = await Vault.openJson(needKey(), secret, `${user.id}|entry|${e.id}`);
      return { ...e, title: s.title, body: s.body, tags: s.tags, photos: e.photos.map((p) => ({ ...p, ...s.photos[p.path], enc: true })) };
    } catch (err) {
      console.warn('Page could not be unlocked:', e.id, err);
      return { ...e, title: '🔒 This page could not be unlocked', broken: true };
    }
  }
  async function openHabit({ secret, ...h }) {
    if (!secret) return h;
    try {
      return { ...h, ...await Vault.openJson(needKey(), secret, `${user.id}|habit|${h.id}`) };
    } catch (err) {
      console.warn('Tracker could not be unlocked:', h.id, err);
      return { ...h, broken: true };
    }
  }

  // ================= saving pages =================
  const when = (v) => (v && !isNaN(Date.parse(v)) ? v : new Date().toISOString());

  async function putEntry(e) {
    if (e.broken) throw new Error(BROKEN);
    const before = saved.get(e.id) || [], added = [], list = [];
    try {
      for (const p of e.photos) {
        if (p.enc) { list.push(p); continue; }
        const done = await upload(e.id, p);
        added.push(done);
        list.push(done);
      }
      await ok(sb.from('entries').upsert({
        user_id: user.id, id: e.id, date: e.date, title: '', body: '', tags: [], favorite: e.favorite,
        secret: await Vault.sealJson(needKey(), {
          title: e.title, body: e.body, tags: e.tags,
          photos: Object.fromEntries(list.map((p) => [p.path, { type: p.type, ...(p.thumb ? { thumb: p.thumb } : {}) }])),
        }, `${user.id}|entry|${e.id}`),
        photos: list.map((p) => ({ path: p.path, bytes: p.bytes, enc: true })),
        created_at: when(e.created_at), updated_at: when(e.updated_at),
      }, { onConflict: 'user_id,id' }));
    } catch (err) {
      // Undo the uploads, unless the connection dropped: then the page may have been
      // saved after all, and deleting its photos would leave holes in it.
      if (!err.offline) await discard(added);
      throw err;
    }
    saved.set(e.id, list);
    unlocked.delete(e.id);
    for (const p of list) photos.set(p.path, p);
    const keep = new Set(list.map((p) => p.path));
    await discard(before.filter((p) => !keep.has(p.path)));
    await sign(list.map((p) => p.path));
    return { ...e, photos: list };
  }

  // "locked" and the padlock are fillers: the real name and emoji are inside "secret".
  async function habitRow(h) {
    if (h.broken) throw new Error(BROKEN);
    return {
      ...openHabitRow(h), name: 'locked', emoji: '🔒',
      secret: await Vault.sealJson(needKey(), { name: h.name, emoji: h.emoji }, `${user.id}|habit|${h.id}`),
    };
  }
  const openHabitRow = (h) => ({ user_id: user.id, id: h.id, weekly_goal: h.weekly_goal, created_at: when(h.created_at) });

  // ================= the same interface as storage.js =================
  const Store = {
    persistent: true,
    get usage() { return usage; },
    cleanBackup: Local.cleanBackup,
    getSettings: Local.getSettings,
    saveSettings: Local.saveSettings,
    get openLocks() { return unlocked.size; },
    // Something an <img> can show right now, or '' if openPhoto() has to unlock it first.
    photoUrl: (p) => shown.get(p.path) || (!p.enc && links.has(p.path) ? links.get(p.path).url : ''),
    async openPhoto(path) {
      if (!shown.has(path)) {
        const url = URL.createObjectURL(await Store.photoBlob(photos.get(path)));
        if (shown.has(path)) URL.revokeObjectURL(url); else shown.set(path, url);
        if (shown.size > 120) {
          const [oldest, old] = shown.entries().next().value;
          shown.delete(oldest);
          URL.revokeObjectURL(old);
        }
      }
      return shown.get(path);
    },

    async getAll() {
      needKey();
      const [habitRows, checks, moods, rows, settings] = await Promise.all([
        all('habits', 'id,name,emoji,weekly_goal,created_at,secret', 'created_at', 'id'),
        all('checks', 'habit_id,date', 'habit_id', 'date'),
        all('moods', 'date,score', 'date'),
        all('entries', 'id,date,title,body,tags,favorite,photos,created_at,updated_at,secret', 'date', 'id'),
        Local.getSettings(),
        readUsage(),
      ]);
      unlocked.clear();
      for (const r of [...habitRows, ...rows]) if (!r.secret) unlocked.add(r.id);
      const habits = await Promise.all(habitRows.map(openHabit)), entries = await Promise.all(rows.map(openEntry));
      await sign(entries.flatMap((e) => e.photos.map((p) => p.path)));
      saved.clear();
      for (const e of entries) {
        saved.set(e.id, e.photos);
        for (const p of e.photos) photos.set(p.path, p);
      }
      return { habits, checks, moods, entries, settings };
    },

    saveHabit: (h) => serial(async () => {
      await ok(sb.from('habits').upsert(await habitRow(h), { onConflict: 'user_id,id' }));
      unlocked.delete(h.id);
    }),

    // Locks everything that was saved before locking existed. One item at a time, and an
    // old photo is only removed once its page is saved with the locked one. So it can be
    // stopped or cut off at any moment, and started again.
    lockOld: (progress, signal) => serial(async () => {
      const habits = (await all('habits', 'id,name,emoji,weekly_goal,created_at,secret', 'id')).filter((h) => !h.secret);
      const pages = (await all('entries', 'id,date,title,body,tags,favorite,photos,created_at,updated_at,secret', 'date', 'id')).filter((e) => !e.secret);
      const total = habits.length + pages.length;
      let at = 0;
      for (const h of habits) {
        signal.throwIfAborted();
        await ok(sb.from('habits').upsert(await habitRow(h), { onConflict: 'user_id,id' }));
        progress(++at, total);
      }
      for (const e of pages) {
        signal.throwIfAborted();
        saved.set(e.id, e.photos);
        await putEntry(e);
        progress(++at, total);
      }
    }),
    deleteHabit: (id) => serial(async () => {
      await ok(sb.from('habits').delete().eq('user_id', user.id).eq('id', id));
      unlocked.delete(id);
    }),

    setCheck: (habitId, date, on) => serial(() => ok(on
      ? sb.from('checks').upsert({ user_id: user.id, habit_id: habitId, date }, { onConflict: 'user_id,habit_id,date', ignoreDuplicates: true })
      : sb.from('checks').delete().eq('user_id', user.id).eq('habit_id', habitId).eq('date', date))),

    setMood: (date, score) => serial(() => ok(score
      ? sb.from('moods').upsert({ user_id: user.id, date, score }, { onConflict: 'user_id,date' })
      : sb.from('moods').delete().eq('user_id', user.id).eq('date', date))),

    saveEntry: (e) => serial(() => putEntry(e)),
    deleteEntry: (id) => serial(async () => {
      await ok(sb.from('entries').delete().eq('user_id', user.id).eq('id', id));
      unlocked.delete(id);
      const gone = saved.get(id) || [];
      saved.delete(id);
      await discard(gone);
    }),

    // Downloads one photo through its signed link. "no-store" because a copy the page
    // already showed may not be readable from code.
    async photoBlob(p, signal) {
      await sign([p.path]);
      if (!links.has(p.path)) throw new Error('No link for this photo');
      const res = await fetch(links.get(p.path).url, { signal, cache: 'no-store' });
      if (!res.ok) {
        links.delete(p.path); // maybe the link expired: get a new one next time
        throw new Error('Photo download failed with status ' + res.status);
      }
      if (!p.enc) return res.blob();
      return new Blob([await Vault.openBytes(needKey(), await res.arrayBuffer(), p.path)], { type: p.type || 'image/jpeg' });
    },

    // Merges: whatever is already in the account is skipped and stays as it is. So after
    // an interruption you can import the same file again and it carries on.
    importAll: (json, { progress = () => {}, readPhoto, signal } = {}) => serial(async () => {
      const data = Local.cleanBackup(json);
      let lost = 0;
      const ids = new Map();
      const uuid = (id) => {
        if (UUID.test(id)) return id;
        if (!ids.has(id)) ids.set(id, crypto.randomUUID());
        return ids.get(id);
      };
      const bulk = async (table, rows, options) => {
        for (let i = 0; i < rows.length; i += 500) await ok(sb.from(table).upsert(rows.slice(i, i + 500), options));
      };
      const have = new Set((await all('habits', 'id', 'id')).map((h) => h.id));
      const habits = await Promise.all(data.habits.map((h) => ({ ...h, id: uuid(h.id) })).filter((h) => !have.has(h.id)).map(habitRow));
      await bulk('habits', habits, { onConflict: 'user_id,id', ignoreDuplicates: true });
      await bulk('checks', data.checks.map((c) => ({ user_id: user.id, habit_id: uuid(c.habit_id), date: c.date })),
        { onConflict: 'user_id,habit_id,date', ignoreDuplicates: true });
      await bulk('moods', data.moods.map((m) => ({ user_id: user.id, ...m })), { onConflict: 'user_id,date', ignoreDuplicates: true });
      const fresh = data.entries.map((e) => ({ ...e, id: uuid(e.id) })).filter((e) => !saved.has(e.id));
      for (const [i, e] of fresh.entries()) {
        if (signal) signal.throwIfAborted(); // stops between pages, never halfway through one
        progress(i + 1, fresh.length);
        const done = await Local.unpack(e, readPhoto);
        lost += done.lost;
        await putEntry(done.entry);
      }
      return { habits: habits.length, entries: fresh.length, lost };
    }),
  };

  // ================= accounts =================
  function loadSdk() {
    if (window.supabase) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SDK;
      s.integrity = SDK_HASH;
      s.crossOrigin = 'anonymous';
      s.onload = resolve;
      s.onerror = () => { s.remove(); reject(new Error('Could not reach the internet. Check your connection and try again.')); };
      document.head.append(s);
    });
  }

  function refuseSecretKeys(key) {
    let role = '';
    try { role = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role; } catch (err) { /* not that kind of key */ }
    if (role === 'service_role' || key.startsWith('sb_secret_')) {
      throw new Error('config.js contains a SECRET key, which would let anyone read everything. Replace it with the anon public key, and create a new secret key in Supabase because this one may have been seen.');
    }
  }

  // Email links can only come back to a real web address, not to a double-clicked file.
  const backHere = /^http/.test(location.protocol) ? location.origin + location.pathname : undefined;

  let vault = null; // the locked keys, as stored in the database

  const ready = (made, oldId) => ({
    code: made.code,
    async save() {
      if (oldId) {
        // Only replaces the very vault that was opened, never one made somewhere else since.
        const rows = await ok(sb.from('vaults').update({ vault: made.vault }).eq('user_id', user.id).eq('vault->>id', oldId).select('user_id'));
        if (!rows.length) throw new Error('Your account was changed on another device. Refresh the page and try again.');
      } else {
        const { error } = await sb.from('vaults').insert({ user_id: user.id, vault: made.vault });
        if (error && error.code === '23505') throw new Error('A passphrase was already chosen on another device. Refresh the page and enter that one.');
        if (error) throw explain(error);
      }
      vault = made.vault;
      key = made.key;
      await Vault.remember(user.id, vault.id, key);
    },
  });

  const Cloud = {
    get email() { return user ? user.email : ''; },
    get userId() { return user ? user.id : ''; },
    recovering: false, // true after clicking the link in a "forgot password" email
    linkError: '',

    get lastBackup() { return (user && user.user_metadata && user.user_metadata.last_backup) || ''; },
    async setLastBackup(date) {
      user = (await ok(sb.auth.updateUser({ data: { last_backup: date } }))).user;
    },

    // Returns true when someone is logged in.
    async init() {
      refuseSecretKeys(cfg.SUPABASE_ANON_KEY);
      await loadSdk();
      if (!sb) {
        const hash = new URLSearchParams(location.hash.slice(1));
        Cloud.recovering = hash.get('type') === 'recovery';
        const query = new URLSearchParams(location.search), failed = hash.get('error') ? hash : query;
        if (failed.get('error')) {
          Cloud.linkError = failed.get('error_code') === 'otp_expired'
            ? 'That email link has expired or was already used. Try logging in, or ask for a new link.'
            : 'Signing in did not finish. Please try again.';
          history.replaceState(null, '', location.pathname);
        }
        sb = window.supabase.createClient(cfg.SUPABASE_URL.trim().replace(/\/+$/, ''), cfg.SUPABASE_ANON_KEY.trim());
        // If the account changes in another tab, start again rather than mix two people's data.
        sb.auth.onAuthStateChange((event, session) => {
          const id = session ? session.user.id : null;
          if (user && id !== user.id) location.reload();
        });
      }
      const { data, error } = await sb.auth.getSession();
      if (error) throw explain(error);
      user = data.session ? data.session.user : null;
      if (!user) Cloud.recovering = false;
      return !!user;
    },

    // ---------- the passphrase ----------
    // 'open': this device knows the key. 'locked': ask for the passphrase. 'new': none chosen yet.
    async vaultState() {
      if (key) return 'open';
      const rows = await all('vaults', 'vault', 'user_id');
      if (!rows.length) {
        // Never start a second vault while something is locked with the first one.
        const locked = await Promise.all(['entries', 'habits'].map((t) => all(t, 'id,secret', 'id')));
        if (locked.flat().some((r) => r.secret)) throw new Error('Your locked key is missing from the database, so nothing was changed. Please do not save anything new, and ask for help.');
        return 'new';
      }
      vault = rows[0].vault;
      const known = await Vault.recall(user.id);
      if (known && known.id === vault.id) { key = known.key; return 'open'; }
      return 'locked';
    },
    async unlock(passphrase) {
      const got = await Vault.open(vault, 'passphrase', passphrase);
      if (!got) return false;
      key = got.key;
      await Vault.remember(user.id, vault.id, key);
      return true;
    },
    // Each of these gives { code, save }: show the recovery code first, then call save().
    newVault: async (passphrase) => ready(await Vault.make(passphrase), null),
    // proof is the current passphrase or the recovery code. Gives null when it is wrong.
    async changePassphrase(kind, proof, passphrase) {
      const rows = await all('vaults', 'vault', 'user_id'); // it may have changed on another device
      if (!rows.length) throw new Error('Your account was changed on another device. Refresh the page and try again.');
      vault = rows[0].vault;
      const got = await Vault.open(vault, kind, proof);
      return got && ready(await Vault.make(passphrase, got), vault.id);
    },

    // Returns true if logged in straight away, false if the email must be confirmed first.
    async signUp(email, password) {
      const data = await ok(sb.auth.signUp({ email, password, options: { emailRedirectTo: backHere } }));
      user = data.session ? data.session.user : null;
      return !!user;
    },
    async logIn(email, password) {
      user = (await ok(sb.auth.signInWithPassword({ email, password }))).user;
    },
    // True when Google is switched on in Supabase. The answer decides if the button shows.
    googleReady() {
      if (!backHere) return Promise.resolve(false); // Google cannot return to a double-clicked file
      if (!google) {
        google = fetch(cfg.SUPABASE_URL.trim().replace(/\/+$/, '') + '/auth/v1/settings', { headers: { apikey: cfg.SUPABASE_ANON_KEY.trim() } })
          .then((r) => r.json()).then((s) => !!(s.external && s.external.google)).catch(() => false);
      }
      return google;
    },
    // Leaves for Google; the app starts again, logged in, when Google sends you back.
    withGoogle: () => ok(sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: backHere, queryParams: { prompt: 'select_account' } } })),
    async logOut() {
      await line; // let unfinished saves finish
      await Vault.forget(user.id);
      await sb.auth.signOut({ scope: 'local' });
      location.reload();
    },
    forgot: (email) => ok(sb.auth.resetPasswordForEmail(email, { redirectTo: backHere })),
    async newPassword(password) {
      await ok(sb.auth.updateUser({ password }));
      Cloud.recovering = false;
    },

    // Removes every photo and row, but not the login itself.
    wipe: () => serial(async () => {
      const box = sb.storage.from(BUCKET);
      const list = async (folder) => {
        const items = [];
        for (;;) {
          const page = await ok(box.list(folder, { limit: 1000, offset: items.length }));
          items.push(...page);
          if (page.length < 1000) return items.map((x) => `${folder}/${x.name}`);
        }
      };
      const files = [];
      for (const folder of await list(user.id)) files.push(...await list(folder));
      for (let i = 0; i < files.length; i += 100) await ok(box.remove(files.slice(i, i + 100)));
      for (const table of ['entries', 'checks', 'moods', 'habits', 'vaults']) await ok(sb.from(table).delete().eq('user_id', user.id));
      await count('sub_usage', Number.MAX_SAFE_INTEGER);
      await Vault.forget(user.id);
      key = vault = null;
      for (const m of [saved, links, photos, shown]) m.clear();
    }),
  };

  window.LocalStore = Local;
  window.Store = Store;
  window.Cloud = Cloud;
})();
