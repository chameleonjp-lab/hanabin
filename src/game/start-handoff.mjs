// Staged only. Do not wire this to a published game until its current reader
// and ownership are confirmed. Holds new receipts across module failures.
const origin = 'https://chameleonjp-lab.github.io';
const validSlug = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function makeStartHandoff({slug, host, storage, newId, now, load, backup, enabled = false}) {
  if (!validSlug.test(slug)) throw new TypeError('invalid game');
  const prefix = 'chameleonjp-lab:pre-client-start:v1:' + slug + ':';
  let busy, cached, attempt = 0, dirty = false;
  // A failed first write must not discard the UUID/time in the live tab.
  const awaitingStorage = new Map();
  const backupWrites = new Map();
  const backupStarted = new Set();
  function persistWaiting() {
    for (const [key, raw] of awaitingStorage) {
      try {
        const existing = storage.getItem(key);
        if (existing === null) storage.setItem(key, raw);
        if (storage.getItem(key) === raw) awaitingStorage.delete(key);
      } catch { /* Keep the exact row until storage is writable again. */ }
      if (backup && awaitingStorage.has(key) && !backupWrites.has(key)) {
        // Backup writes may complete after this call. Keep the memory copy
        // until a durable transaction completes, and never mint a new ID.
        backupStarted.add(key);
        const write = Promise.resolve().then(() => backup.put(key, raw)).then(() => {
          if (awaitingStorage.get(key) === raw) awaitingStorage.delete(key);
        }).catch(() => {}).finally(() => backupWrites.delete(key));
        backupWrites.set(key, write);
      }
    }
  }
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
    if (!permitted) return Promise.resolve();
    persistWaiting();
    if (host.navigator?.onLine === false) return Promise.resolve();
    if (busy) { dirty = true; return busy; }
    if (!backup && !pending().length) return Promise.resolve();
    busy = Promise.resolve().then(async () => {
      async function durablePending() {
        await Promise.all([...backupWrites.values()]);
        const local = pending();
        if (!backup) return local;
        let rows;
        try { rows = await backup.list(prefix); } catch { return local; }
        const unique = new Map(local.map(x => [x.key, x]));
        for (const {key, raw} of rows) {
          if (typeof key !== 'string' || !key.startsWith(prefix)) continue;
          let row;
          try { row = JSON.parse(raw); } catch { continue; }
          if (uuid.test(row?.id) && key === prefix + row.id && row.slug === slug &&
              Number.isSafeInteger(row.startedAt) && row.startedAt >= 0) {
            backupStarted.add(key);
            if (!unique.has(key)) unique.set(key, {key, raw, row});
            else if (unique.get(key).raw !== raw) unique.delete(key); // Do not acknowledge conflicting copies.
          }
        }
        return [...unique.values()];
      }
      do {
        dirty = false;
        const queued = await durablePending();
        if (!queued.length) continue;
        // Failed imports can stay cached in this document. Each new recovery
        // event can use a fresh URL; no timer retries are started here.
        const mod = cached || await load(attempt);
        if (mod.recordPlayStart?.batchOnlyProtocol !== 1) {
          // Leave old receivers alone; hand off only with the same stable ID/time.
          cached = undefined;
          attempt += 1;
          return;
        }
        cached = mod;
        for (const {key, raw, row} of queued) {
          // Remain legacy-owned until an approved cutover; the receiving
          // module must explicitly support stable ID/time and report ownership.
          const request = {id: row.id, startedAt: row.startedAt, legacyOwned:true};
          const receiver = mod.recordPlayStart;
          let acknowledged;
          try {
            acknowledged = typeof receiver.durable === "function"
              ? await receiver.durable(slug, request)
              : receiver(slug, request);
          } catch {
            continue; // Keep this receipt; independently stored starts can still transfer.
          }
          if (acknowledged !== true) continue;
          if (backup && backupStarted.has(key)) {
            try { await backup.removeIfEqual(key, raw); backupStarted.delete(key); } catch { /* Retry the same ID. */ }
          }
          try { if (storage.getItem(key) === raw) storage.removeItem(key); } catch { /* Keep processing independently acknowledged IDs. */ }
        }
      } while (dirty);
    }).catch(() => { cached = undefined; attempt += 1; }).finally(() => { busy = undefined; });
    return busy;
  }
  function recordStart() {
    if (!permitted) return null;
    try {
      const id = newId(), startedAt = now();
      if (!uuid.test(id) || !Number.isSafeInteger(startedAt) || startedAt < 0) return null;
      const key = prefix + id;
      if (awaitingStorage.has(key)) return null;
      try { if (storage.getItem(key) !== null) return null; } catch { /* Backup may still be writable. */ }
      const raw = JSON.stringify({id, slug, startedAt});
      awaitingStorage.set(key, raw);
      void resume();
      return awaitingStorage.has(key) ? null : id;
    } catch { return null; }
  }
  return {recordStart, resume};
}
