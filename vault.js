/* My 2027 - vault.js. Created using Anthropic Claude.
 *
 * End-to-end encryption, using only the browser's built-in crypto.
 *
 *   data key       random, made once per person; locks all words and photos (AES-256-GCM)
 *   passphrase     locks the data key (PBKDF2, 600,000 rounds, so guessing is slow)
 *   recovery code  random; locks a second copy of the data key
 *
 * The server only ever gets the two locked copies. The passphrase, the recovery code
 * and the open data key never leave the device. Lose both the passphrase and the
 * recovery code, and nobody can open the data again.
 */
(function () {
  'use strict';

  const ROUNDS = 600000;
  const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // no I, L, O or U: easy to misread
  const enc = new TextEncoder(), dec = new TextDecoder();
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));

  function toText(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  }
  const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  // "label" says what the data belongs to. It is checked on opening, so the server
  // cannot quietly swap one page or photo for another.
  async function sealBytes(key, bytes, label) {
    const iv = random(12);
    const locked = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, key, bytes));
    const out = new Uint8Array(12 + locked.length);
    out.set(iv);
    out.set(locked, 12);
    return out;
  }
  async function openBytes(key, bytes, label) {
    const b = new Uint8Array(bytes);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: enc.encode(label) }, key, b.subarray(12)));
  }
  const sealJson = async (key, value, label) => toText(await sealBytes(key, enc.encode(JSON.stringify(value)), label));
  const openJson = async (key, text, label) => JSON.parse(dec.decode(await openBytes(key, toBytes(text), label)));

  const cleanPhrase = (s) => String(s).normalize('NFKC').trim();
  const cleanCode = (s) => String(s).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');

  async function wrappingKey(secret, salt, rounds) {
    const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function lockKey(raw, secret, label) {
    const salt = random(16);
    return { salt: toText(salt), rounds: ROUNDS, key: toText(await sealBytes(await wrappingKey(secret, salt, ROUNDS), raw, label)) };
  }
  const usable = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

  // Makes a vault around a data key: a new one, or an existing one when the passphrase changes.
  async function make(passphrase, old) {
    const raw = old ? old.raw : random(32), id = old ? old.id : crypto.randomUUID();
    const code = [...random(32)].map((b) => LETTERS[b & 31]).join('').replace(/(.{4})(?=.)/g, '$1-');
    const vault = {
      v: 1, id,
      passphrase: await lockKey(raw, cleanPhrase(passphrase), 'passphrase|' + id),
      recovery: await lockKey(raw, cleanCode(code), 'recovery|' + id),
    };
    return { vault, code, key: await usable(raw) };
  }

  // kind is 'passphrase' or 'recovery'. Resolves to { key, raw, id }, or null when it does not fit.
  async function open(vault, kind, secret) {
    const part = vault[kind], clean = kind === 'recovery' ? cleanCode(secret) : cleanPhrase(secret);
    const wrap = await wrappingKey(clean, toBytes(part.salt), part.rounds);
    try {
      const raw = await openBytes(wrap, toBytes(part.key), kind + '|' + vault.id);
      return { raw, id: vault.id, key: await usable(raw) };
    } catch (err) {
      return null;
    }
  }

  // ---------- remembering the key on this device, in a form scripts cannot read out ----------
  function keyStore(mode, fn) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('my2027-keys', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('keys', { keyPath: 'user' });
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const tx = req.result.transaction('keys', mode), out = fn(tx.objectStore('keys'));
        tx.oncomplete = () => { req.result.close(); resolve(out.result); };
        tx.onerror = tx.onabort = () => { req.result.close(); reject(tx.error); };
      };
    });
  }
  const remember = (user, id, key) => keyStore('readwrite', (s) => s.put({ user, id, key })).catch((err) => console.warn('Key not remembered:', err));
  const recall = (user) => keyStore('readonly', (s) => s.get(user)).catch(() => null);
  const forget = (user) => keyStore('readwrite', (s) => s.delete(user)).catch((err) => console.warn('Key not forgotten:', err));

  window.Vault = { sealBytes, openBytes, sealJson, openJson, make, open, remember, recall, forget };
})();
