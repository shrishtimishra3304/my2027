/* My 2027 - sw.js (service worker). Created using Anthropic Claude.
 *
 * Keeps a copy of the app's own files so it still opens on a bad connection.
 * It never stores your memories, photos or login: anything going to Supabase
 * passes straight through.
 */
'use strict';

const CACHE = 'my2027-app-2';
const FILES = ['./', 'index.html', 'style.css', 'config.js', 'storage.js', 'vault.js', 'storage-cloud.js', 'backup-zip.js', 'app.js',
  'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const OURS = new Set(FILES.map((f) => new URL(f, self.registration.scope).href));
const LIBRARIES = 'https://cdn.jsdelivr.net/npm/'; // pinned versions, so they never change

self.addEventListener('install', (ev) => {
  self.skipWaiting();
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll([...OURS].map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('my2027-') && name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

// Newest version first; the saved copy is only used when the network fails.
async function fresh(request, key) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request.url, { cache: 'no-cache' });
    if (res.ok) await cache.put(key, res.clone());
    return res;
  } catch (err) {
    const saved = await cache.match(key);
    if (saved) return saved;
    throw err;
  }
}

async function library(request) {
  const cache = await caches.open(CACHE), saved = await cache.match(request.url);
  if (saved) return saved;
  const res = await fetch(request);
  if (res.ok && res.type === 'cors') await cache.put(request.url, res.clone());
  return res;
}

self.addEventListener('fetch', (ev) => {
  const { request } = ev, url = request.url.split(/[?#]/)[0];
  if (request.method !== 'GET') return;
  if (OURS.has(url)) ev.respondWith(fresh(request, url));
  else if (url.startsWith(LIBRARIES)) ev.respondWith(library(request));
});
