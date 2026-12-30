/* My 2027 - storage.js (local version). Created using Anthropic Claude.
 *
 * The rest of the app only ever talks to window.Store. When config.js is filled in,
 * storage-cloud.js replaces it with one that has the same functions:
 *
 *   getAll() -> { habits, checks, moods, entries, settings }
 *   saveHabit(h)   deleteHabit(id)   setCheck(habitId, date, on)   setMood(date, score|null)
 *   saveEntry(e)   deleteEntry(id)   saveSettings(s)   exportAll()   importAll(json, options)
 *
 * Data lives in IndexedDB. If the browser refuses that, it falls back to memory
 * and Store.persistent becomes false, so the app can warn that nothing is kept.
 */
(function () {
  'use strict';

  const DB_NAME = 'my2027';
  const STORES = { habits: 'id', checks: 'key', moods: 'date', entries: 'id', settings: 'key' };
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const PHOTO_FILE = /^photos\/[\w.-]+$/; // a photo inside a ZIP backup
  const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

  // ---------- two interchangeable backends: read(store) and write(operations) ----------

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        for (const [name, keyPath] of Object.entries(STORES)) {
          req.result.createObjectStore(name, { keyPath });
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => req.result.close();
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
  }

  function idbBackend(db) {
    return {
      read: (store) => new Promise((resolve, reject) => {
        const req = db.transaction(store).objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
      // All operations go in one transaction: either everything is saved or nothing is.
      write: (ops) => new Promise((resolve, reject) => {
        const tx = db.transaction([...new Set(ops.map((o) => o[0]))], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Could not save'));
        for (const [store, op, value] of ops) tx.objectStore(store)[op](value);
      }),
    };
  }

  function memoryBackend() {
    const data = {};
    for (const name of Object.keys(STORES)) data[name] = new Map();
    return {
      read: async (store) => [...data[store].values()],
      write: async (ops) => {
        for (const [store, op, value] of ops) {
          if (op === 'put') data[store].set(value[STORES[store]], value);
          else data[store].delete(value);
        }
      },
    };
  }

  const ready = (async () => {
    try {
      return idbBackend(await openDb());
    } catch (err) {
      console.warn('IndexedDB unavailable, using memory only:', err);
      Store.persistent = false;
      return memoryBackend();
    }
  })();

  const read = async (store) => (await ready).read(store);
  const write = async (ops) => { if (ops.length) await (await ready).write(ops); };

  const checkRow = (habitId, date) => ({ key: habitId + '|' + date, habit_id: habitId, date });

  // ---------- backup files are untrusted input, so keep only what we recognise ----------

  const str = (v, max) => String(v == null ? '' : v).slice(0, max);
  const list = (v) => (Array.isArray(v) ? v : []);

  function cleanBackup(json) {
    if (!json || json.app !== 'my2027' || !Array.isArray(json.entries) || !Array.isArray(json.habits)) {
      throw new Error('This file does not look like a My 2027 backup.');
    }
    const habits = json.habits.filter((h) => h && h.id && h.name).map((h) => ({
      id: str(h.id, 64),
      name: str(h.name, 40),
      emoji: str(h.emoji, 16) || '🌸',
      weekly_goal: Math.min(7, Math.max(1, Math.round(Number(h.weekly_goal)) || 5)),
      created_at: str(h.created_at, 40),
    }));
    const known = new Set(habits.map((h) => h.id));
    return {
      habits,
      checks: list(json.checks).filter((c) => c && known.has(c.habit_id) && DATE.test(c.date))
        .map((c) => checkRow(c.habit_id, c.date)),
      moods: list(json.moods).filter((m) => m && DATE.test(m.date) && Number.isInteger(m.score) && m.score >= 1 && m.score <= 7)
        .map((m) => ({ date: m.date, score: m.score })),
      entries: json.entries.filter((e) => e && e.id && DATE.test(e.date)).map((e) => ({
        id: str(e.id, 64),
        date: e.date,
        title: str(e.title, 120),
        body: str(e.body, 100000),
        tags: list(e.tags).map((t) => str(t, 30)).filter(Boolean),
        favorite: !!e.favorite,
        photos: list(e.photos).filter((p) => p && (PHOTO.test(p.ref) || PHOTO_FILE.test(p.file))).map((p) => ({
          ...(PHOTO.test(p.ref) ? { ref: p.ref } : { file: p.file }),
          bytes: Number(p.bytes) || 0,
          ...(PHOTO.test(p.thumb) ? { thumb: p.thumb } : {}),
        })),
        created_at: str(e.created_at, 40),
        updated_at: str(e.updated_at, 40),
      })),
    };
  }

  // Swaps photos that point into a ZIP for the real pictures. Unreadable ones are dropped.
  async function unpack(entry, readPhoto) {
    const photos = [];
    for (const { file, ...p } of entry.photos) {
      const ref = p.ref || (readPhoto && await readPhoto(file));
      if (PHOTO.test(ref)) photos.push({ ...p, ref });
    }
    return { entry: { ...entry, photos }, lost: entry.photos.length - photos.length };
  }

  // ---------- the public interface ----------

  const Store = {
    persistent: true,
    cleanBackup,
    unpack,
    getSettings: async () => (await read('settings'))[0] || {},

    async getAll() {
      const [habits, checks, moods, entries, settings] = await Promise.all(Object.keys(STORES).map(read));
      return {
        habits: habits.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))),
        checks: checks.map(({ habit_id, date }) => ({ habit_id, date })),
        moods,
        entries,
        settings: settings[0] || {},
      };
    },

    saveHabit: (h) => write([['habits', 'put', h]]),

    async deleteHabit(id) {
      const checks = (await read('checks')).filter((c) => c.habit_id === id);
      await write([['habits', 'delete', id], ...checks.map((c) => ['checks', 'delete', c.key])]);
    },

    setCheck(habitId, date, on) {
      const row = checkRow(habitId, date);
      return write([on ? ['checks', 'put', row] : ['checks', 'delete', row.key]]);
    },

    setMood: (date, score) => write([score ? ['moods', 'put', { date, score }] : ['moods', 'delete', date]]),

    // Returns the page as stored. The cloud version swaps photo data for file paths.
    saveEntry: async (e) => { await write([['entries', 'put', e]]); return e; },
    deleteEntry: (id) => write([['entries', 'delete', id]]),
    saveSettings: (s) => write([['settings', 'put', { ...s, key: 'main' }]]),

    // The PIN hash is left out on purpose: it belongs to this device only.
    async exportAll() {
      const { habits, checks, moods, entries } = await Store.getAll();
      return { app: 'my2027', version: 1, exported_at: new Date().toISOString(), habits, checks, moods, entries };
    },

    // Merges: items in the backup are added or updated, everything else stays.
    async importAll(json, { readPhoto } = {}) {
      const data = cleanBackup(json);
      let lost = 0;
      for (const [i, e] of data.entries.entries()) {
        const done = await unpack(e, readPhoto);
        data.entries[i] = done.entry;
        lost += done.lost;
      }
      const ops = [];
      for (const store of ['habits', 'checks', 'moods', 'entries']) {
        for (const row of data[store]) ops.push([store, 'put', row]);
      }
      await write(ops);
      return { habits: data.habits.length, entries: data.entries.length, lost };
    },
  };

  window.Store = Store;
})();
