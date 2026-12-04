(() => {
  'use strict';

  // Draft-versus-disk reconciliation.
  //
  // The editor autosaves drafts (text, name, checkpoint, history) as JSON in
  // localStorage, but a FileSystemFileHandle cannot be serialised into JSON.
  // Handles therefore live in IndexedDB, keyed by document id, and a restored
  // draft is reconciled with the file on disk before its guarded save path is
  // trusted again. The decision logic in this file is pure and unit-tested;
  // the editor supplies the DOM, dialogs and announcements around it.

  // Three-way comparison of the exact on-disk representations:
  //   checkpoint - what the editor last read from, or wrote to, the file
  //   draft      - what the restored draft currently holds
  //   disk       - what the file contains now (null when it could not be read)
  function compareDraftToDisk({ checkpoint, draft, disk }) {
    if (typeof disk !== 'string') return 'unreadable';
    if (disk === checkpoint) return draft === checkpoint ? 'unchanged' : 'clean';
    if (draft === checkpoint) return 'disk-moved';
    if (disk === draft) return 'converged';
    return 'conflict';
  }

  // What restore should do with one document, given whether a stored handle
  // was found, the permission state for it, and the comparison verdict.
  //   attach     - reattach the handle; the guarded save path is restored
  //   ask        - the file moved (with or without draft edits); ask the user
  //   pending    - a handle exists but may not be read yet; keep it for the
  //                save flow, which asks for permission on a user gesture
  //   unverified - nothing could be checked; the document stays marked
  function planReconciliation({ hasHandle, permission, verdict }) {
    if (!hasHandle) return 'unverified';
    if (permission !== 'granted') return 'pending';
    if (verdict === 'clean' || verdict === 'unchanged' || verdict === 'converged') return 'attach';
    if (verdict === 'disk-moved' || verdict === 'conflict') return 'ask';
    return 'unverified';
  }

  // Read permission is queried, never requested, during restore: requesting
  // needs a user gesture, and the existing save flow already requests it.
  async function queryHandlePermission(handle) {
    if (!handle || typeof handle.queryPermission !== 'function') return 'unsupported';
    try {
      return await handle.queryPermission({ mode: 'read' });
    } catch {
      return 'denied';
    }
  }

  // A tiny promise wrapper over IndexedDB holding one handle per document id.
  // Every operation resolves (never rejects): when storage is missing or
  // fails, the store reports the handle as absent and the editor degrades to
  // its previous behaviour plus the unverified marking.
  function createHandleStore(idb) {
    const databaseName = 'tsuzuri-markdown-handles';
    const storeName = 'handles';
    const unavailable = {
      available: false,
      put: () => Promise.resolve(false),
      get: () => Promise.resolve(null),
      remove: () => Promise.resolve(false),
      keys: () => Promise.resolve([]),
    };
    if (!idb || typeof idb.open !== 'function') return unavailable;

    let databasePromise = null;
    function open() {
      if (!databasePromise) {
        databasePromise = new Promise((resolve) => {
          let request;
          try {
            request = idb.open(databaseName, 1);
          } catch {
            resolve(null);
            return;
          }
          request.onupgradeneeded = () => {
            const db = request.result;
            if (db && !db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
          };
          request.onsuccess = () => resolve(request.result || null);
          request.onerror = () => resolve(null);
          request.onblocked = () => resolve(null);
        });
      }
      return databasePromise;
    }

    // Resolves to { value } on success and null on any failure, so a stored
    // value of "absent" (undefined from get) stays distinguishable in code
    // paths that care, while callers can simply treat null as "no handle".
    function run(mode, action) {
      return open().then((db) => new Promise((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        let request;
        try {
          request = action(db.transaction(storeName, mode).objectStore(storeName));
        } catch {
          resolve(null);
          return;
        }
        request.onsuccess = () => resolve({ value: request.result });
        request.onerror = () => resolve(null);
      }));
    }

    return {
      available: true,
      async put(id, handle) {
        return (await run('readwrite', (store) => store.put(handle, String(id)))) !== null;
      },
      async get(id) {
        const outcome = await run('readonly', (store) => store.get(String(id)));
        return outcome ? outcome.value ?? null : null;
      },
      async remove(id) {
        return (await run('readwrite', (store) => store.delete(String(id)))) !== null;
      },
      async keys() {
        const outcome = await run('readonly', (store) => store.getAllKeys());
        return outcome && Array.isArray(outcome.value) ? outcome.value.map(String) : [];
      },
    };
  }

  const handleStore = createHandleStore(typeof indexedDB !== 'undefined' ? indexedDB : null);

  window.tsuzuriReconcile = {
    compareDraftToDisk,
    planReconciliation,
    queryHandlePermission,
    createHandleStore,
    handleStore,
  };
})();
