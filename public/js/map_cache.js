/**
 * Persistent IndexedDB binary cache for pre-baked map GLB buffers with
 * content-hash invalidation, GLB header validation, and graceful fallback.
 */

const GLB_MAGIC = 0x46546c67; // "glTF" little-endian
const GLB_VERSION = 2;
const GLB_MIN_BYTES = 20;

function isArrayBuffer(buf) {
  return buf instanceof ArrayBuffer || Object.prototype.toString.call(buf) === "[object ArrayBuffer]";
}

function toArrayBuffer(buf) {
  if (!buf) return null;
  if (isArrayBuffer(buf)) return buf;
  if (ArrayBuffer.isView(buf)) {
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  return null;
}

export function isValidGlbBuffer(buf) {
  if (!buf) return false;
  let view = null;
  if (ArrayBuffer.isView(buf)) {
    view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  } else if (isArrayBuffer(buf)) {
    view = new DataView(buf);
  }
  if (!view || view.byteLength < GLB_MIN_BYTES) return false;
  return (
    view.getUint32(0, true) === GLB_MAGIC &&
    view.getUint32(4, true) === GLB_VERSION &&
    view.getUint32(8, true) === view.byteLength
  );
}

export function createMapAssetCache({
  indexedDB = globalThis.indexedDB,
  fetchFn = globalThis.fetch,
  dbName = "fps-map-cache-v1",
  storeName = "maps",
} = {}) {
  let dbPromise = null;

  function openDb() {
    if (!indexedDB || typeof indexedDB.open !== "function") return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (db && !db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName, { keyPath: "mapId" });
          }
        };
        req.onsuccess = () => {
          const db = req.result || null;
          if (db) {
            try {
              db.onclose = () => {
                dbPromise = null;
              };
              db.onversionchange = () => {
                dbPromise = null;
                try {
                  db.close?.();
                } catch {}
              };
            } catch {}
          }
          resolve(db);
        };
        req.onerror = () => {
          dbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          dbPromise = null;
          resolve(null);
        };
      } catch {
        dbPromise = null;
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function runStoreOp(mode, op) {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      try {
        const tx = db.transaction(storeName, mode);
        tx.onerror = (e) => {
          e?.preventDefault?.();
          finish(null);
        };
        tx.onabort = () => finish(null);
        const store = tx.objectStore(storeName);
        const req = op(store);
        req.onsuccess = () => finish(req.result ?? null);
        req.onerror = (e) => {
          e?.preventDefault?.();
          finish(null);
        };
      } catch {
        dbPromise = null;
        finish(null);
      }
    });
  }

  async function getValidCachedRecord(mapId, expectedHash) {
    if (!mapId || !expectedHash) return { hit: false, corrupt: false };
    const record = await runStoreOp("readonly", (store) => store.get(mapId));
    if (!record) return { hit: false, corrupt: false };
    const buffer = toArrayBuffer(record.buffer);
    if (!isValidGlbBuffer(buffer)) return { hit: false, corrupt: true };
    if (record.hash !== expectedHash) return { hit: false, corrupt: false };
    return { hit: true, corrupt: false, buffer };
  }

  async function evictMapCache(mapId) {
    if (!mapId) return;
    await runStoreOp("readwrite", (store) => store.delete(mapId));
  }

  async function hasCachedMapHash(mapId, hash) {
    const cached = await getValidCachedRecord(mapId, hash);
    return cached.hit;
  }

  async function loadMapGlbCached(mapId, manifestEntry) {
    if (!mapId || !manifestEntry?.glb || !manifestEntry?.hash) {
      throw new Error(`Invalid manifest entry for map "${mapId}"`);
    }
    const cached = await getValidCachedRecord(mapId, manifestEntry.hash);
    if (cached.hit) {
      return { buffer: cached.buffer, source: "idb", hash: manifestEntry.hash };
    }
    if (cached.corrupt) {
      await evictMapCache(mapId);
    }
    if (typeof fetchFn !== "function") {
      throw new Error(`Cannot fetch map "${mapId}": fetchFn is unavailable`);
    }
    const res = await fetchFn(manifestEntry.glb);
    if (!res?.ok) {
      throw new Error(`Failed to fetch map "${mapId}" (${manifestEntry.glb}): HTTP ${res?.status ?? "error"}`);
    }
    const buffer = toArrayBuffer(await res.arrayBuffer());
    if (!isValidGlbBuffer(buffer)) {
      throw new Error(`Invalid GLB header for map "${mapId}" (${manifestEntry.glb})`);
    }
    await runStoreOp("readwrite", (store) =>
      store.put({ mapId, hash: manifestEntry.hash, buffer, updatedAt: Date.now() }),
    );
    return { buffer, source: "network", hash: manifestEntry.hash };
  }

  return {
    loadMapGlbCached,
    hasCachedMapHash,
    evictMapCache,
  };
}
