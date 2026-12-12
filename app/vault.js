/* DocuVault encrypted storage.
 * - Everything (metadata + page images) is stored in IndexedDB encrypted with AES-256-GCM.
 * - A random data key (DEK) is wrapped by a key derived from the passphrase (PBKDF2-SHA256).
 * - Backups (.dvault) are encrypted with a separate backup passphrase; format documented in README.
 */
(function (root) {
  'use strict';
  const DB_NAME = 'docuvault', DB_VER = 1;
  const KDF_ITER = 600000;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

  let db = null, dek = null, cache = null; // cache: Map id -> doc meta

  function openDB() {
    if (db) return Promise.resolve(db);
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
        if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('pages')) { const s = d.createObjectStore('pages', { keyPath: 'id' }); s.createIndex('docId', 'docId'); }
      };
      r.onsuccess = () => { db = r.result; res(db); };
      r.onerror = () => rej(r.error);
    });
  }
  function tx(stores, mode, fn) {
    return openDB().then(d => new Promise((res, rej) => {
      const t = d.transaction(stores, mode); let out;
      Promise.resolve(fn(t)).then(v => { out = v; });
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('aborted'));
    }));
  }
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function kekFrom(pass, salt, iter) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey']);
  }
  async function encrypt(key, bytes) {
    const iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    return { iv, ct };
  }
  async function decrypt(key, iv, ct) { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct)); }

  async function getMeta(k) { return tx(['meta'], 'readonly', t => req(t.objectStore('meta').get(k))); }
  async function setMeta(k, v) { return tx(['meta'], 'readwrite', t => { t.objectStore('meta').put(v, k); }); }

  const Vault = {
    async isInitialized() { return !!(await getMeta('keyring')); },
    isUnlocked() { return !!dek; },

    async create(pass) {
      if (await this.isInitialized()) throw new Error('Vault already exists');
      const salt = rand(16);
      const kek = await kekFrom(pass, salt, KDF_ITER);
      const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
      const wiv = rand(12);
      const wrapped = await crypto.subtle.wrapKey('raw', fresh, kek, { name: 'AES-GCM', iv: wiv });
      await setMeta('keyring', { v: 1, salt, iter: KDF_ITER, wiv, wrapped, created: Date.now() });
      // reuse the derived key (no second slow PBKDF2 run); keep only a non-extractable copy in memory
      dek = await crypto.subtle.unwrapKey('raw', wrapped, kek, { name: 'AES-GCM', iv: wiv }, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await this._loadCache();
    },

    async unlock(pass) {
      const kr = await getMeta('keyring'); if (!kr) throw new Error('No vault');
      const kek = await kekFrom(pass, kr.salt, kr.iter);
      try {
        dek = await crypto.subtle.unwrapKey('raw', kr.wrapped, kek, { name: 'AES-GCM', iv: kr.wiv },
          { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      } catch (e) { dek = null; return false; }
      await this._loadCache();
      return true;
    },

    lock() { dek = null; cache = null; },

    async changePassphrase(oldPass, newPass) {
      const kr = await getMeta('keyring');
      const oldKek = await kekFrom(oldPass, kr.salt, kr.iter);
      let raw;
      try {
        const k = await crypto.subtle.unwrapKey('raw', kr.wrapped, oldKek, { name: 'AES-GCM', iv: kr.wiv },
          { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
        raw = k;
      } catch (e) { return false; }
      const salt = rand(16), wiv = rand(12);
      const kek = await kekFrom(newPass, salt, KDF_ITER);
      const wrapped = await crypto.subtle.wrapKey('raw', raw, kek, { name: 'AES-GCM', iv: wiv });
      await setMeta('keyring', { ...kr, salt, iter: KDF_ITER, wiv, wrapped });
      return true;
    },

    async _loadCache() {
      const rows = await tx(['docs'], 'readonly', t => req(t.objectStore('docs').getAll()));
      cache = new Map();
      for (const r of rows) {
        try { cache.set(r.id, JSON.parse(dec.decode(await decrypt(dek, r.iv, r.ct)))); } catch (e) { console.warn('doc decrypt failed', r.id); }
      }
    },

    listDocs() { return cache ? Array.from(cache.values()) : []; },
    getDoc(id) { return cache && cache.get(id); },

    /** Save/replace a doc. newPages: [{id, blob}] for pages not yet stored. */
    async saveDoc(doc, newPages, opts) {
      if (!dek) throw new Error('Locked');
      const encPages = [];
      for (const p of (newPages || [])) {
        const bytes = new Uint8Array(await p.blob.arrayBuffer());
        const e = await encrypt(dek, bytes);
        encPages.push({ id: p.id, docId: doc.id, iv: e.iv, ct: e.ct });
      }
      if (!(opts && opts.keepUpdated) || !doc.updated) doc.updated = Date.now();
      const e = await encrypt(dek, enc.encode(JSON.stringify(doc)));
      // drop pages that were removed from the doc
      const old = cache.get(doc.id);
      const removed = old ? old.pages.map(p => p.id).filter(id => !doc.pages.some(p => p.id === id)) : [];
      await tx(['docs', 'pages'], 'readwrite', t => {
        const ps = t.objectStore('pages');
        for (const p of encPages) ps.put(p);
        for (const id of removed) ps.delete(id);
        t.objectStore('docs').put({ id: doc.id, iv: e.iv, ct: e.ct });
      });
      cache.set(doc.id, doc);
      return doc;
    },

    async getPageBlob(id) {
      if (!dek) throw new Error('Locked');
      const r = await tx(['pages'], 'readonly', t => req(t.objectStore('pages').get(id)));
      if (!r) return null;
      return new Blob([await decrypt(dek, r.iv, r.ct)], { type: 'image/jpeg' });
    },

    async deleteDoc(id) {
      const doc = cache.get(id); if (!doc) return;
      await tx(['docs', 'pages'], 'readwrite', t => {
        for (const p of doc.pages) t.objectStore('pages').delete(p.id);
        t.objectStore('docs').delete(id);
      });
      cache.delete(id);
    },

    /** Encrypted settings (e.g. the category list). */
    async getSecure(k, def) {
      if (!dek) throw new Error('Locked');
      const r = await getMeta('sec:' + k); if (!r) return def;
      try { return JSON.parse(dec.decode(await decrypt(dek, r.iv, r.ct))); } catch (e) { return def; }
    },
    async setSecure(k, v) {
      if (!dek) throw new Error('Locked');
      const e = await encrypt(dek, enc.encode(JSON.stringify(v)));
      await setMeta('sec:' + k, { iv: e.iv, ct: e.ct });
    },

    async getSetting(k, def) { const s = (await getMeta('settings')) || {}; return k in s ? s[k] : def; },
    async setSetting(k, v) { const s = (await getMeta('settings')) || {}; s[k] = v; await setMeta('settings', s); },

    /** Encrypted backup of the whole vault. Returns a Blob (.dvault). */
    async exportBackup(pass, onProgress) {
      if (!dek) throw new Error('Locked');
      const docs = this.listDocs();
      const parts = [], pages = [];
      let offset = 0, done = 0;
      const total = docs.reduce((s, d) => s + d.pages.length, 0);
      for (const d of docs) for (const p of d.pages) {
        const b = new Uint8Array(await (await this.getPageBlob(p.id)).arrayBuffer());
        pages.push({ id: p.id, docId: d.id, mime: 'image/jpeg', offset, length: b.length });
        parts.push(b); offset += b.length;
        onProgress && onProgress(++done / Math.max(1, total));
      }
      const categories = await this.getSecure('categories', null);
      const manifest = enc.encode(JSON.stringify({ format: 'docuvault-backup', version: 1, created: new Date().toISOString(), categories, docs, pages }));
      const plain = new Uint8Array(8 + manifest.length + offset);
      plain.set(enc.encode('DVP1'), 0);
      new DataView(plain.buffer).setUint32(4, manifest.length);
      plain.set(manifest, 8);
      let o = 8 + manifest.length; for (const p of parts) { plain.set(p, o); o += p.length; }
      const salt = rand(16), iv = rand(12);
      const key = await kekFrom(pass, salt, KDF_ITER);
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
      const head = new Uint8Array(4 + 1 + 4 + 16 + 12);
      head.set(enc.encode('DVLT'), 0); head[4] = 1;
      new DataView(head.buffer).setUint32(5, KDF_ITER);
      head.set(salt, 9); head.set(iv, 25);
      await this.setSetting('lastBackup', Date.now());
      return new Blob([head, ct], { type: 'application/octet-stream' });
    },

    /** Restore a .dvault into this vault (merges; existing documents with the same id are kept). */
    async importBackup(file, pass) {
      if (!dek) throw new Error('Locked');
      const buf = new Uint8Array(await file.arrayBuffer());
      if (dec.decode(buf.slice(0, 4)) !== 'DVLT' || buf[4] !== 1) throw new Error('Not a DocuVault backup file');
      const iter = new DataView(buf.buffer, buf.byteOffset).getUint32(5);
      const salt = buf.slice(9, 25), iv = buf.slice(25, 37);
      const key = await kekFrom(pass, salt, iter);
      let plain;
      try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, buf.slice(37))); }
      catch (e) { throw new Error('Wrong backup passphrase (or file is damaged)'); }
      if (dec.decode(plain.slice(0, 4)) !== 'DVP1') throw new Error('Unknown backup payload');
      const mlen = new DataView(plain.buffer).getUint32(4);
      const man = JSON.parse(dec.decode(plain.slice(8, 8 + mlen)));
      const dataStart = 8 + mlen;
      let added = 0, skipped = 0;
      for (const d of man.docs) {
        if (cache.has(d.id)) { skipped++; continue; }
        const newPages = d.pages.map(p => {
          const e = man.pages.find(x => x.id === p.id);
          return { id: p.id, blob: new Blob([plain.slice(dataStart + e.offset, dataStart + e.offset + e.length)], { type: 'image/jpeg' }) };
        });
        await this.saveDoc(d, newPages); added++;
      }
      return { added, skipped, categories: man.categories || [], docCategories: man.docs.map(d => d.category) };
    },

    async wipe() {
      dek = null; cache = null;
      if (db) { db.close(); db = null; }
      await new Promise((res, rej) => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = res; r.onerror = () => rej(r.error); r.onblocked = res; });
    }
  };

  root.Vault = Vault;
})(typeof self !== 'undefined' ? self : this);
