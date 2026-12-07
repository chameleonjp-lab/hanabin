// Staged only. Do not wire this to a published game until its current reader
// and ownership are confirmed. Holds new receipts across module failures.
const origin = 'https://chameleonjp-lab.github.io';
const validSlug = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function makeStartHandoff({slug, host, storage, newId, now, load, enabled = false}) {
  if (!validSlug.test(slug)) throw new TypeError('invalid game');
  const prefix = 'chameleonjp-lab:pre-client-start:v1:' + slug + ':';
  let busy, cached, attempt = 0, dirty = false;
  const permitted = enabled && host.location?.origin === origin;
  function pending() {
    try {
      return Array.from({length: storage.length}, (_, i) => storage.key(i)).filter(k => k?.startsWith(prefix)).flatMap(key => {
        const raw = storage.getItem(key);
        let row;
        try { row = JSON.parse(raw); } catch { return []; }
        return uuid.test(row?.id) && key === prefix + row.id && row.slug === slug &&
          Number.isSafeInteger(row.startedAt) && row.startedAt >= 0 ? [{key, raw, row}] : [];
      });
    } catch { return []; }
  }
  function resume() {
    if (!permitted || host.navigator?.onLine === false) return Promise.resolve();
    if (busy) { dirty = true; return busy; }
    if (!pending().length) return Promise.resolve();
    busy = Promise.resolve().then(async () => {
      // A failed browser module import can be cached in this document.
      // A small bounded retry suffix gives recovery events a fresh import.
      const mod = cached || await load(attempt);
      if (mod.recordPlayStart?.batchOnlyProtocol !== 1) { cached = undefined; attempt = Math.min(attempt + 1, 5); return; }
      cached = mod;
      do {
        dirty = false;
        for (const {key, raw, row} of pending()) {
          // Remain legacy-owned until an approved cutover; the receiving
          // module must explicitly support stable ID/time and report ownership.
          if (mod.recordPlayStart(slug, {id: row.id, startedAt: row.startedAt, legacyOwned:true}) === true
              && storage.getItem(key) === raw) storage.removeItem(key);
        }
      } while (dirty);
    }).catch(() => { cached = undefined; attempt = Math.min(attempt + 1, 5); }).finally(() => { busy = undefined; });
    return busy;
  }
  function recordStart() {
    if (!permitted) return null;
    try {
      const id = newId(), startedAt = now();
      if (!uuid.test(id) || !Number.isSafeInteger(startedAt) || startedAt < 0) return null;
      const key = prefix + id;
      if (storage.getItem(key) !== null) return null;
      const raw = JSON.stringify({id, slug, startedAt});
      storage.setItem(key, raw);
      if (storage.getItem(key) !== raw) return null;
      void resume();
      return id;
    } catch { return null; }
  }
  return {recordStart, resume};
}
