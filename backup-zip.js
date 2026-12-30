/* My 2027 - backup-zip.js. Created using Anthropic Claude.
 *
 * Makes and opens ZIP backups:
 *   data.json                  trackers, check-ins, moods and pages
 *   photos/2027-01-31_1.jpg    every photo, named after the day of its page
 *   README.txt                 how to restore
 *
 * window.ZipBackup.make(...) builds one, window.ZipBackup.open(file) reads one.
 */
(function () {
  'use strict';

  // Pinned version plus a fingerprint: the browser refuses the file if it was altered.
  const SRC = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
  const HASH = 'sha256-rMfkFFWoB2W1/Zx+4bgHim0WC7vKRVrq6FTeZclH1Z4=';
  const AT_ONCE = 4; // downloads running side by side
  const TRIES = 3;

  function loadLibrary() {
    if (window.JSZip) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SRC;
      s.integrity = HASH;
      s.crossOrigin = 'anonymous';
      s.onload = resolve;
      s.onerror = () => { s.remove(); reject(new Error('ZIP files need the internet. Check your connection and try again.')); };
      document.head.append(s);
    });
  }

  const wait = (ms, signal) => new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

  const readme = (data, missing) => [
    'MY 2027 BACKUP',
    `Made on ${new Date().toLocaleString()}`,
    `Memories: ${data.entries.length}, trackers: ${data.habits.length}`,
    '',
    'WHAT IS INSIDE',
    '  photos/     your pictures, named after the day of their page',
    '  data.json   your pages, trackers, check-ins and moods (opens in any text editor)',
    '',
    'HOW TO RESTORE',
    '  1. Open My 2027 and log in.',
    '  2. Go to Settings, then Restore a backup, and choose this ZIP file.',
    '     Do not unpack it first. What is already in your account stays as it is.',
    '',
    'KEEP IT PRIVATE',
    '  Anyone who has this file can read your journal and see your photos.',
    ...(missing.length ? ['', 'PHOTOS THAT COULD NOT BE DOWNLOADED', ...missing.map((m) => '  ' + m)] : []),
    '',
  ].join('\r\n');

  /* data      what Store.getAll() returns
   * getPhoto  (photo, signal) => Promise<Blob>
   * progress  (done, total) => void
   * askRetry  (howMany) => Promise<boolean>, asked when some photos keep failing
   * Resolves to { blob, missing }, where missing is the number of photos left out. */
  async function make({ data, getPhoto, progress, askRetry, signal }) {
    await loadLibrary();
    const zip = new JSZip(), perDay = {}, blobs = new Map();
    const jobs = data.entries.flatMap((e) => e.photos.map((photo) => ({ photo, date: e.date, n: (perDay[e.date] = (perDay[e.date] || 0) + 1) })));
    progress(0, jobs.length);

    async function fetchOne(job) {
      for (let t = 1; ; t++) {
        try {
          signal.throwIfAborted();
          blobs.set(job.photo, await getPhoto(job.photo, signal));
          progress(blobs.size, jobs.length);
          return;
        } catch (err) {
          if (signal.aborted) throw signal.reason;
          if (t === TRIES) { console.warn('Photo failed:', job.date, err); return; }
          await wait(t * 1000, signal);
        }
      }
    }
    let todo = jobs;
    while (todo.length) {
      const queue = [...todo];
      await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length) await fetchOne(queue.shift()); }));
      todo = jobs.filter((j) => !blobs.has(j.photo));
      if (todo.length && !(await askRetry(todo.length))) break;
    }
    signal.throwIfAborted();

    const names = new Map();
    for (const j of jobs) {
      const blob = blobs.get(j.photo);
      if (!blob) continue;
      const name = `photos/${j.date}_${j.n}.${{ 'image/png': 'png', 'image/webp': 'webp' }[blob.type] || 'jpg'}`;
      names.set(j.photo, name);
      zip.file(name, blob);
    }
    const entries = data.entries.map((e) => ({
      ...e,
      photos: e.photos.filter((p) => names.has(p)).map((p) => ({ file: names.get(p), bytes: p.bytes, ...(p.thumb ? { thumb: p.thumb } : {}) })),
    }));
    zip.file('data.json', JSON.stringify({
      app: 'my2027', version: 2, exported_at: new Date().toISOString(), habits: data.habits, checks: data.checks, moods: data.moods, entries,
    }, null, 1), { compression: 'DEFLATE' });
    zip.file('README.txt', readme(data, todo.map((j) => `${j.date}, photo ${j.n}`)));
    // Photos are compressed already, so they are stored as they are. (streamFiles would
    // save memory, but some unzip programs cannot open the result.)
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    signal.throwIfAborted();
    return { blob, missing: todo.length };
  }

  // Trust what the bytes say, not the file name.
  function imageType(b) {
    if (b[0] === 0xFF && b[1] === 0xD8) return 'image/jpeg';
    if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
    if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
    return '';
  }

  /* Resolves to { json, readPhoto }. Photos are unpacked one by one when asked for,
   * so a big backup does not fill the memory. readPhoto gives a data URL or null. */
  async function open(file) {
    await loadLibrary();
    let zip, json;
    try {
      zip = await JSZip.loadAsync(file);
      json = JSON.parse(await zip.file('data.json').async('string'));
    } catch (err) {
      throw new Error('This ZIP is damaged or is not a My 2027 backup.');
    }
    return {
      json,
      async readPhoto(name) {
        const item = zip.file(name);
        if (!item) return null;
        try {
          const bytes = await item.async('uint8array'), type = imageType(bytes);
          if (!type) return null;
          return await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => reject(r.error);
            r.readAsDataURL(new Blob([bytes], { type }));
          });
        } catch (err) {
          console.warn('Could not unpack', name, err);
          return null;
        }
      },
    };
  }

  window.ZipBackup = { make, open };
})();
