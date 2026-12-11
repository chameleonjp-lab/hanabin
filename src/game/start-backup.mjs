// This database contains only fixed start UUIDs/timestamps. No ranking data.
export function createStartBackup(host, slug) {
  try { if (!host.indexedDB) return undefined; }
  catch { /* A temporary denial is not the same as a missing API. */ }
  const databaseName = 'chameleonjp-lab:pre-client-start-backup:v1:' + slug;
  const storeName = 'receipts';
  const open = (create) => new Promise((resolve, reject) => {
    const factory = host.indexedDB;
    if (!factory) { reject(Error('start backup unavailable')); return; }
    const req = factory.open(databaseName, 1);
    let blocked = false, absent = false;
    req.onblocked = () => { blocked = true; reject(Error('start backup blocked')); };
    req.onerror = () => absent ? resolve(null) : reject(req.error);
    req.onupgradeneeded = () => {
      if (!create) { absent = true; req.transaction.abort(); return; }
      if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName);
    };
    req.onsuccess = () => { if (blocked) req.result.close(); else resolve(req.result); };
  });
  async function transact(mode, apply, create = mode === 'readwrite') {
    const db = await open(create);
    if (!db) return [];
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let value;
        tx.onabort = () => reject(tx.error ?? Error('start backup aborted'));
        tx.oncomplete = () => resolve(value);
        apply(store, v => { value = v; });
      });
    } finally { db.close(); }
  }
  return {
    put(key, raw) {
      return transact('readwrite', store => {
        const req = store.get(key);
        // A duplicate or raced request never overwrites the original value.
        req.onsuccess = () => {
          if (req.result === undefined) store.add(raw, key);
          else if (req.result !== raw) store.transaction.abort();
        };
      });
    },
    reserve(key, opposite, raw) {
      if (key === opposite) throw new TypeError('opposite route must be distinct');
      return transact('readwrite', (store, result) => {
        // Keep a conflicting attempt out of both routes permanently. Otherwise
        // reopening after the legacy entry drains could promote the late copy.
        const held = 'collision:' + key;
        function hold() {
          const add = store.add(raw, held);
          add.onsuccess = () => result(false);
        }
        const blocked = store.get(held);
        blocked.onsuccess = () => {
          if (blocked.result !== undefined) return result(false);
          const other = store.get(opposite);
          other.onsuccess = () => {
            if (other.result !== undefined) return hold();
            const own = store.get(key);
            own.onsuccess = () => {
              if (own.result === raw) return result(true);
              if (own.result !== undefined) return hold();
              const add = store.add(raw, key);
              add.onsuccess = () => result(true);
            };
          };
        };
      });
    },
    list(prefix) {
      return transact('readonly', (store, result) => {
        const rows = [];
        const req = store.openCursor(host.IDBKeyRange.bound(prefix, prefix + '\uffff'));
        req.onsuccess = () => {
          const c = req.result;
          if (!c) { result(rows); return; }
          rows.push({key:c.key, raw:c.value});
          c.continue();
        };
      });
    },
    removeIfEqual(key, raw) {
      return transact('readwrite', store => {
        const req = store.get(key);
        req.onsuccess = () => { if (req.result === raw) store.delete(key); };
      }, false);
    },
  };
}
