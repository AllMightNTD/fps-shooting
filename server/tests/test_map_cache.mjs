/**
 * Unit tests for public/js/map_cache.js:
 * - isValidGlbBuffer() header validation & typed-array/view edge cases
 * - createMapAssetCache() IDB hit, hash invalidation, corruption recovery & eviction
 * - Graceful fallback on null/blocked IndexedDB and QuotaExceededError
 * - Rejection without IDB pollution on HTTP error or invalid downloaded GLB
 * - hasCachedMapHash() & evictMapCache()
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createMapAssetCache, isValidGlbBuffer } from "../../public/js/map_cache.js";

function makeDummyGlbBuffer(byteLength = 64) {
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, byteLength, true); // total length
  return buf;
}

function createInMemoryIdbStub({
  failOpen = false,
  blockedOpen = false,
  putError = null,
  putAsyncError = null,
  deleteError = null,
} = {}) {
  const records = new Map();
  let deletedKeys = [];

  function makeReq(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    queueMicrotask(() => executor(req));
    return req;
  }

  const storeApi = {
    get(key) {
      return makeReq((req) => {
        req.result = records.get(key);
        req.onsuccess?.({ target: req });
      });
    },
    put(value) {
      if (putError) throw putError;
      return makeReq((req) => {
        if (putAsyncError) {
          req.error = putAsyncError;
          req.onerror?.({ target: req });
          return;
        }
        records.set(value.mapId, value);
        req.result = value.mapId;
        req.onsuccess?.({ target: req });
      });
    },
    delete(key) {
      if (deleteError) throw deleteError;
      return makeReq((req) => {
        deletedKeys.push(key);
        records.delete(key);
        req.onsuccess?.({ target: req });
      });
    },
  };

  const dbApi = {
    objectStoreNames: { contains: () => true },
    createObjectStore() {},
    transaction() {
      return {
        onerror: null,
        onabort: null,
        oncomplete: null,
        objectStore() {
          return storeApi;
        },
      };
    },
  };

  return {
    records,
    deletedKeys,
    async seed(mapId, value) {
      records.set(mapId, value);
    },
    open() {
      return makeReq((req) => {
        if (blockedOpen) {
          req.onblocked?.({ target: req });
          return;
        }
        if (failOpen) {
          req.error = new Error("IDB open failed");
          req.onerror?.({ target: req });
          return;
        }
        req.result = dbApi;
        req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
    },
  };
}

test("isValidGlbBuffer validates GLB header and handles edge cases safely", () => {
  const valid = makeDummyGlbBuffer(64);
  assert.equal(isValidGlbBuffer(valid), true);

  // Invalid inputs
  assert.equal(isValidGlbBuffer(null), false);
  assert.equal(isValidGlbBuffer(undefined), false);
  assert.equal(isValidGlbBuffer({ byteLength: 20 }), false);
  assert.equal(isValidGlbBuffer("glTF"), false);
  assert.equal(isValidGlbBuffer(makeDummyGlbBuffer(19)), false);
  assert.equal(isValidGlbBuffer(new ArrayBuffer(0)), false);

  // Wrong magic
  const badMagic = makeDummyGlbBuffer(32);
  new DataView(badMagic).setUint32(0, 0x12345678, true);
  assert.equal(isValidGlbBuffer(badMagic), false);

  // Wrong version
  const badVersion = makeDummyGlbBuffer(32);
  new DataView(badVersion).setUint32(4, 1, true);
  assert.equal(isValidGlbBuffer(badVersion), false);

  // Length mismatch
  const badLength = makeDummyGlbBuffer(32);
  new DataView(badLength).setUint32(8, 64, true);
  assert.equal(isValidGlbBuffer(badLength), false);

  // Uint8Array and DataView with non-zero byteOffset
  const backing = new Uint8Array(100);
  const inner = new Uint8Array(makeDummyGlbBuffer(32));
  backing.set(inner, 17);
  const slicedView = new Uint8Array(backing.buffer, 17, 32);
  assert.equal(isValidGlbBuffer(slicedView), true);
  assert.equal(isValidGlbBuffer(new DataView(backing.buffer, 17, 32)), true);
});

test("loadMapGlbCached hits IDB on matching hash, invalidates on mismatch, and recovers from corruption", async () => {
  const validBufA = makeDummyGlbBuffer(64);
  const validBufB = makeDummyGlbBuffer(80);
  const idbStub = createInMemoryIdbStub();
  let fetches = 0;
  const cache = createMapAssetCache({
    indexedDB: idbStub,
    fetchFn: async () => {
      fetches++;
      const buf = fetches === 1 ? validBufA : validBufB;
      return { ok: true, arrayBuffer: async () => buf.slice(0) };
    },
  });

  // Miss -> network
  const first = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "abc123" });
  assert.equal(first.source, "network");
  assert.equal(first.hash, "abc123");
  assert.equal(first.buffer.byteLength, 64);
  assert.equal(fetches, 1);

  // Hit -> IDB
  const second = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "abc123" });
  assert.equal(second.source, "idb");
  assert.equal(second.hash, "abc123");
  assert.equal(second.buffer.byteLength, 64);
  assert.equal(fetches, 1);

  // Hash mismatch -> re-fetch & update IDB
  const third = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "def456" });
  assert.equal(third.source, "network");
  assert.equal(third.hash, "def456");
  assert.equal(third.buffer.byteLength, 80);
  assert.equal(fetches, 2);
  assert.equal(await cache.hasCachedMapHash("desert", "def456"), true);
  assert.equal(await cache.hasCachedMapHash("desert", "abc123"), false);

  // Corrupted IDB payload under matching hash -> evicted & re-fetched cleanly
  await idbStub.seed("desert", { mapId: "desert", hash: "def456", buffer: new Uint8Array([1, 2, 3, 4]).buffer });
  assert.equal(await cache.hasCachedMapHash("desert", "def456"), false);

  const recovered = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "def456" });
  assert.equal(recovered.source, "network");
  assert.equal(fetches, 3);
  assert.ok(idbStub.deletedKeys.includes("desert"));
  assert.equal(isValidGlbBuffer(recovered.buffer), true);
  assert.equal(await cache.hasCachedMapHash("desert", "def456"), true);
});

test("loadMapGlbCached normalizes Uint8Array with non-zero byteOffset from IDB to exact ArrayBuffer", async () => {
  const idbStub = createInMemoryIdbStub();
  const backing = new Uint8Array(100);
  backing.set(new Uint8Array(makeDummyGlbBuffer(40)), 23);
  const view = new Uint8Array(backing.buffer, 23, 40);
  await idbStub.seed("harbor", { mapId: "harbor", hash: "h-view", buffer: view });

  let fetches = 0;
  const cache = createMapAssetCache({
    indexedDB: idbStub,
    fetchFn: async () => {
      fetches++;
      return { ok: true, arrayBuffer: async () => makeDummyGlbBuffer(40) };
    },
  });

  const hit = await cache.loadMapGlbCached("harbor", { glb: "/model/dist/map_harbor.glb", hash: "h-view" });
  assert.equal(hit.source, "idb");
  assert.equal(fetches, 0);
  assert.ok(hit.buffer instanceof ArrayBuffer);
  assert.equal(hit.buffer.byteLength, 40);
  assert.equal(isValidGlbBuffer(hit.buffer), true);
});

test("loadMapGlbCached falls back cleanly when IndexedDB is null, blocked, failing, or throws QuotaExceededError", async () => {
  const validBuf = makeDummyGlbBuffer(48);
  const fetchOk = async () => ({ ok: true, arrayBuffer: async () => validBuf.slice(0) });

  // Null IndexedDB
  const noIdbCache = createMapAssetCache({ indexedDB: null, fetchFn: fetchOk });
  const fallbackNull = await noIdbCache.loadMapGlbCached("harbor", { glb: "/model/dist/map_harbor.glb", hash: "h1" });
  assert.equal(fallbackNull.source, "network");
  assert.equal(isValidGlbBuffer(fallbackNull.buffer), true);
  assert.equal(await noIdbCache.hasCachedMapHash("harbor", "h1"), false);
  await noIdbCache.evictMapCache("harbor");

  // Blocked open
  const blockedCache = createMapAssetCache({
    indexedDB: createInMemoryIdbStub({ blockedOpen: true }),
    fetchFn: fetchOk,
  });
  const fallbackBlocked = await blockedCache.loadMapGlbCached("harbor", { glb: "/model/dist/map_harbor.glb", hash: "h1" });
  assert.equal(fallbackBlocked.source, "network");
  assert.equal(await blockedCache.hasCachedMapHash("harbor", "h1"), false);

  // Sync QuotaExceededError on put
  const quotaErr = Object.assign(new Error("Storage quota exceeded"), { name: "QuotaExceededError" });
  const quotaSyncCache = createMapAssetCache({
    indexedDB: createInMemoryIdbStub({ putError: quotaErr }),
    fetchFn: fetchOk,
  });
  const fallbackSyncQuota = await quotaSyncCache.loadMapGlbCached("military", { glb: "/model/dist/map_military.glb", hash: "m1" });
  assert.equal(fallbackSyncQuota.source, "network");
  assert.equal(isValidGlbBuffer(fallbackSyncQuota.buffer), true);

  // Async QuotaExceededError on put request
  const quotaAsyncCache = createMapAssetCache({
    indexedDB: createInMemoryIdbStub({ putAsyncError: quotaErr }),
    fetchFn: fetchOk,
  });
  const fallbackAsyncQuota = await quotaAsyncCache.loadMapGlbCached("biolab", { glb: "/model/dist/map_biolab.glb", hash: "b1" });
  assert.equal(fallbackAsyncQuota.source, "network");
  assert.equal(isValidGlbBuffer(fallbackAsyncQuota.buffer), true);
});

test("loadMapGlbCached rejects cleanly on HTTP error or invalid GLB bytes without polluting IDB", async () => {
  const idbStub = createInMemoryIdbStub();

  const httpFailCache = createMapAssetCache({
    indexedDB: idbStub,
    fetchFn: async () => ({ ok: false, status: 404, statusText: "Not Found", arrayBuffer: async () => new ArrayBuffer(0) }),
  });
  await assert.rejects(
    () => httpFailCache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "h1" }),
    /404/,
  );
  assert.equal(idbStub.records.size, 0);

  const corruptNetCache = createMapAssetCache({
    indexedDB: idbStub,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([9, 8, 7, 6]).buffer }),
  });
  await assert.rejects(
    () => corruptNetCache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "h1" }),
    /Invalid GLB/i,
  );
  assert.equal(idbStub.records.size, 0);
  assert.equal(await corruptNetCache.hasCachedMapHash("desert", "h1"), false);
});

test("evictMapCache removes cached entry and handles missing/failing IDB safely", async () => {
  const idbStub = createInMemoryIdbStub();
  const cache = createMapAssetCache({
    indexedDB: idbStub,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => makeDummyGlbBuffer(64) }),
  });

  await cache.loadMapGlbCached("military", { glb: "/model/dist/map_military.glb", hash: "m1" });
  assert.equal(await cache.hasCachedMapHash("military", "m1"), true);

  await cache.evictMapCache("military");
  assert.equal(await cache.hasCachedMapHash("military", "m1"), false);

  const failingOpenCache = createMapAssetCache({
    indexedDB: createInMemoryIdbStub({ failOpen: true }),
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => makeDummyGlbBuffer(64) }),
  });
  await failingOpenCache.evictMapCache("military");
  assert.equal(await failingOpenCache.hasCachedMapHash("military", "m1"), false);
});
