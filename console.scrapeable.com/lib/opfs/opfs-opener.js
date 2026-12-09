// opfs-opener.js — OPFS proxy worker.
//
// Runs in a dedicated Web Worker. Owns every FileSystemSyncAccessHandle for
// the mount. Serves I/O requests from the R-thread worker via a
// SharedArrayBuffer + Atomics handshake.
//
// Why this exists: the R-thread worker cannot create or use SyncAccessHandles
// in the middle of a synchronous C→JS call, because createSyncAccessHandle()
// is async and SyncAccessHandle itself is not transferable across workers.
// So we park the handles here, on an async-friendly worker, and the R thread
// talks to us by writing opcodes into a SAB and blocking on Atomics.wait.
//
// Performance optimizations (v2.2):
//   - DIR_HANDLES: cache FileSystemDirectoryHandle by path. First access to a
//     deep path does O(depth) async getDirectoryHandle calls; subsequent ops
//     in the same tree reuse the cached handle. This is the v2.2 win — for
//     untar of N files in one package directory, we go from N × depth async
//     calls to ~depth async calls total.
//   - DIR_CACHE: memoize directory listings with FIFO cap (1000 dirs).
//     Kept for completeness — its impact on sequential library() loads is
//     small because those rarely repeat-stat.
//   - STAT_CACHE: memoize {kind, size} per path with FIFO cap (10000 paths).
//     Same caveat as DIR_CACHE.
//   - FILE_PATHS: reverse map fileId → path for stat-cache invalidation.
//   - OP_WRITE_BATCH: coalesces WRITE and CLOSE entries into one round-trip.
//     Entry format is 20 bytes; first 4 bytes hold the per-entry opcode so
//     a single batch can carry mixed writes and closes across many fileIds.
//     Untar batch size is bounded at ~2 per file (one WRITE, one CLOSE),
//     flushed by the next file's OP_OPEN. The close-deferral saves one
//     round-trip per file (~33% IPC reduction), not the 70× we measured
//     on write.csv-style workloads. The real untar bottleneck is the async
//     OPFS per-file work, which DIR_HANDLES addresses.
//
// Known single-tab assumption: the caches (and the overall plugin) assume
// one webR session is the only writer to this OPFS root. If two tabs in the
// same origin mount the same OPFS subdir concurrently, one tab can serve a
// stale ENOENT for a path the other just created. Users who need multi-tab
// access should give each tab a distinct `subdir` option at mount time.

"use strict";

console.log("[opfs-opener] script top — parsed, about to register onmessage");

// ---- Protocol constants (kept in sync with opfs-fs.js) ----------------------

const S_STATE     = 0;
const S_OPCODE    = 1;
const S_FILE_ID   = 2;
const S_OFFSET_LO = 3;
const S_OFFSET_HI = 4;
const S_LENGTH    = 5;
const S_RESULT    = 6;
const S_ARGLEN    = 7;
const S_BOOT      = 8;
const S_PROGRESS  = 9;

const P_OPENER_INIT_RECEIVED   = 2;
const P_SAB_WIRED              = 3;
const P_CALLING_GETDIR         = 4;
const P_GOT_ROOT               = 5;
const P_SUBDIR_DONE            = 6;
const P_FLIPPING_BOOT          = 7;
const P_ENTER_RUNLOOP          = 8;
const P_FAIL_NO_STORAGE        = -2;
const P_FAIL_GETDIR_THREW      = -3;
const P_FAIL_SUBDIR_THREW      = -4;
const P_FAIL_OTHER             = -5;

const OP_OPEN        = 1;
const OP_CLOSE       = 2;
const OP_READ        = 3;
const OP_WRITE       = 4;
const OP_GETSIZE     = 5;
const OP_TRUNCATE    = 6;
const OP_MKDIR       = 7;
const OP_UNLINK      = 8;
const OP_STAT        = 9;
const OP_READDIR     = 10;
const OP_FLUSH       = 11;
const OP_RMDIR       = 12;
const OP_RENAME      = 13;
const OP_WRITE_BATCH = 14;
const OP_GET_STATS   = 15;  // v2.2: returns opener-side stats as JSON in data region

const DATA_OFFSET = 256;
// Batch entry is 20 bytes: [op u32][fileId u32][offLo u32][offHi u32][len u32]
// `op` is OP_WRITE (length > 0, writes `data` from the data region) or
// OP_CLOSE (length = 0, flushes and closes the handle for fileId).
const BATCH_ENTRY_SIZE = 20;

const EBADF  = 9;
const ENOENT = 2;
const EEXIST = 17;
const EISDIR = 21;
const ENOTDIR = 20;
const EIO    = 5;
const EINVAL = 22;
const ENOTEMPTY = 39;
const EPERM  = 1;

// Cache size caps. FIFO eviction via Map insertion order.
const STAT_CACHE_LIMIT        = 10000;
const DIR_CACHE_LIMIT         = 1000;
const DIR_HANDLES_LIMIT       = 2000; // caps resident JS references; each
                                      // cached handle is ~1 KB of refcount
                                      // state, so 2000 = ~2 MB worst case.

// ---- Worker state -----------------------------------------------------------

let ROOT = null;
let SAB = null;
let CTRL = null;
let DATA_U8 = null;
let DATA_SIZE = 0;

const HANDLES = new Map();      // file_id → SyncAccessHandle
const FILE_PATHS = new Map();   // file_id → path
let nextFileId = 1;

// Caches — see header comment for semantics.
const DIR_CACHE = new Map();    // parentPath → Map<name, {kind, size}>
const STAT_CACHE = new Map();   // path → {kind, size}
const DIR_HANDLES = new Map();  // path → FileSystemDirectoryHandle (v2.2)

// Cache hit/miss counters (v2.2)
let dirHandleHits = 0, dirHandleMisses = 0;
let dirCacheHits  = 0, dirCacheMisses  = 0;
let statCacheHits = 0, statCacheMisses = 0;

// Batch-size histogram (v2.2): maps size → occurrences. Use a plain object
// for easy JSON serialization via _stats().
const batchSizeHistogram = {};

// Batch telemetry (read by the plugin via a future debug op; for now,
// accessible via console from within the worker).
let lastBatchSize = 0;
let maxBatchSize = 0;
let totalBatches = 0;
let totalBatchedOps = 0;

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

function parentOf(path) {
  if (path === "/" || path === "") return "/";
  const i = path.lastIndexOf("/");
  if (i <= 0) return "/";
  return path.slice(0, i);
}
function basename(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

// ---- Cache helpers ----------------------------------------------------------

function capMap(map, limit) {
  while (map.size > limit) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
}

function invalidateDir(parentPath) {
  DIR_CACHE.delete(parentPath);
}
function invalidatePath(path) {
  STAT_CACHE.delete(path);
  const parent = parentOf(path);
  const entries = DIR_CACHE.get(parent);
  if (entries) entries.delete(basename(path));
  // If the path being invalidated was itself a cached directory handle,
  // drop it and any cached descendant handles. OPFS handle objects go
  // stale when their directory is removed; a lookup on the stale handle
  // would throw NotFoundError, which we'd catch but it's wasted work.
  if (DIR_HANDLES.has(path)) {
    DIR_HANDLES.delete(path);
  }
  const prefix = path + "/";
  for (const key of DIR_HANDLES.keys()) {
    if (key.startsWith(prefix)) DIR_HANDLES.delete(key);
  }
}
function cachePutStat(path, kind, size) {
  STAT_CACHE.set(path, { kind, size });
  capMap(STAT_CACHE, STAT_CACHE_LIMIT);
  const parent = parentOf(path);
  const entries = DIR_CACHE.get(parent);
  if (entries) entries.set(basename(path), { kind, size });
}
function cachePutDir(path, entries) {
  DIR_CACHE.set(path, entries);
  capMap(DIR_CACHE, DIR_CACHE_LIMIT);
}
function cacheUpdateSize(path, newSize) {
  const s = STAT_CACHE.get(path);
  if (s && s.kind === 2 && newSize > s.size) s.size = newSize;
  const parent = parentOf(path);
  const entries = DIR_CACHE.get(parent);
  if (entries) {
    const e = entries.get(basename(path));
    if (e && e.kind === 2 && newSize > e.size) e.size = newSize;
  }
}
function cacheSetSize(path, exactSize) {
  const s = STAT_CACHE.get(path);
  if (s && s.kind === 2) s.size = exactSize;
  const parent = parentOf(path);
  const entries = DIR_CACHE.get(parent);
  if (entries) {
    const e = entries.get(basename(path));
    if (e && e.kind === 2) e.size = exactSize;
  }
}

// ---- Bootstrap --------------------------------------------------------------

self.onerror = (ev) => {
  console.error("[opfs-opener] self.onerror:", ev && (ev.message || ev));
};
self.onunhandledrejection = (ev) => {
  console.error("[opfs-opener] unhandled rejection:", ev && ev.reason);
};

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (!msg || msg.type !== "init") return;

  try {
    SAB = msg.sab;
    if (!(SAB instanceof SharedArrayBuffer)) return;
    CTRL = new Int32Array(SAB, 0, 64);
    DATA_SIZE = SAB.byteLength - DATA_OFFSET;
    DATA_U8 = new Uint8Array(SAB, DATA_OFFSET, DATA_SIZE);
  } catch (err) {
    return;
  }

  Atomics.store(CTRL, S_PROGRESS, P_OPENER_INIT_RECEIVED);
  Atomics.store(CTRL, S_PROGRESS, P_SAB_WIRED);

  try {
    if (!navigator || !navigator.storage || typeof navigator.storage.getDirectory !== "function") {
      Atomics.store(CTRL, S_PROGRESS, P_FAIL_NO_STORAGE);
      Atomics.store(CTRL, S_BOOT, -EIO);
      Atomics.notify(CTRL, S_BOOT);
      return;
    }

    Atomics.store(CTRL, S_PROGRESS, P_CALLING_GETDIR);
    let root;
    try {
      root = await navigator.storage.getDirectory();
    } catch (err) {
      Atomics.store(CTRL, S_PROGRESS, P_FAIL_GETDIR_THREW);
      Atomics.store(CTRL, S_BOOT, -EIO);
      Atomics.notify(CTRL, S_BOOT);
      return;
    }
    Atomics.store(CTRL, S_PROGRESS, P_GOT_ROOT);

    if (msg.subdir) {
      try {
        for (const part of msg.subdir.split("/").filter(Boolean)) {
          root = await root.getDirectoryHandle(part, { create: true });
        }
      } catch (err) {
        Atomics.store(CTRL, S_PROGRESS, P_FAIL_SUBDIR_THREW);
        Atomics.store(CTRL, S_BOOT, -EIO);
        Atomics.notify(CTRL, S_BOOT);
        return;
      }
    }
    Atomics.store(CTRL, S_PROGRESS, P_SUBDIR_DONE);

    ROOT = root;
    Atomics.store(CTRL, S_PROGRESS, P_FLIPPING_BOOT);
    Atomics.store(CTRL, S_BOOT, 1);
    Atomics.notify(CTRL, S_BOOT);

    Atomics.store(CTRL, S_PROGRESS, P_ENTER_RUNLOOP);
    runLoop();
  } catch (err) {
    Atomics.store(CTRL, S_PROGRESS, P_FAIL_OTHER);
    Atomics.store(CTRL, S_BOOT, -EIO);
    Atomics.notify(CTRL, S_BOOT);
  }
};

console.log("[opfs-opener] onmessage handler registered, waiting for init");

// Expose telemetry on globalThis for devtools inspection.
globalThis.__opfsStats = () => ({
  handles: HANDLES.size,
  statCache: STAT_CACHE.size,
  dirCache: DIR_CACHE.size,
  dirHandles: DIR_HANDLES.size,
  dirHandleHits, dirHandleMisses,
  dirHandleHitRate: (dirHandleHits + dirHandleMisses)
    ? (dirHandleHits / (dirHandleHits + dirHandleMisses)).toFixed(3)
    : "0.000",
  statCacheHits, statCacheMisses,
  dirCacheHits, dirCacheMisses,
  lastBatchSize,
  maxBatchSize,
  totalBatches,
  totalBatchedOps,
  avgBatchSize: totalBatches ? (totalBatchedOps / totalBatches).toFixed(2) : "0",
  batchSizeHistogram: { ...batchSizeHistogram },
});

// Reset counters — useful for scoping measurements to a specific workload
// (e.g., zero the counters, run webr::install("dplyr"), then snapshot).
globalThis.__opfsResetStats = () => {
  dirHandleHits = dirHandleMisses = 0;
  dirCacheHits = dirCacheMisses = 0;
  statCacheHits = statCacheMisses = 0;
  lastBatchSize = maxBatchSize = 0;
  totalBatches = totalBatchedOps = 0;
  for (const k of Object.keys(batchSizeHistogram)) delete batchSizeHistogram[k];
};

// ---- Main loop --------------------------------------------------------------

async function runLoop() {
  for (;;) {
    const w = Atomics.waitAsync(CTRL, S_STATE, 0);
    if (w.async) await w.value;
    if (Atomics.load(CTRL, S_STATE) !== 1) continue;
    try {
      await handleRequest();
    } catch (err) {
      console.error("[opfs-opener] unexpected error:", err);
      Atomics.store(CTRL, S_RESULT, -EIO);
    }
    Atomics.store(CTRL, S_STATE, 2);
    Atomics.notify(CTRL, S_STATE);
  }
}

// ---- Request dispatch -------------------------------------------------------

async function handleRequest() {
  const op      = Atomics.load(CTRL, S_OPCODE);
  const fileId  = Atomics.load(CTRL, S_FILE_ID);
  const offLo   = Atomics.load(CTRL, S_OFFSET_LO) >>> 0;
  const offHi   = Atomics.load(CTRL, S_OFFSET_HI) >>> 0;
  const offset  = offHi * 0x100000000 + offLo;
  const length  = Atomics.load(CTRL, S_LENGTH) >>> 0;
  const argLen  = Atomics.load(CTRL, S_ARGLEN) >>> 0;

  switch (op) {
    case OP_OPEN:        return handleOpen(argLen);
    case OP_CLOSE:       return handleClose(fileId);
    case OP_READ:        return handleRead(fileId, offset, length);
    case OP_WRITE:       return handleWrite(fileId, offset, length);
    case OP_GETSIZE:     return handleGetSize(fileId);
    case OP_TRUNCATE:    return handleTruncate(fileId, offset);
    case OP_MKDIR:       return handleMkdir(argLen);
    case OP_UNLINK:      return handleUnlink(argLen);
    case OP_RMDIR:       return handleRmdir(argLen);
    case OP_STAT:        return handleStat(argLen);
    case OP_READDIR:     return handleReaddir(argLen);
    case OP_FLUSH:       return handleFlush(fileId);
    case OP_RENAME:      return handleRename(argLen);
    case OP_WRITE_BATCH: return handleWriteBatch(argLen, length);
    case OP_GET_STATS:   return handleGetStats();
    default:
      Atomics.store(CTRL, S_RESULT, -EINVAL);
  }
}

// ---- Op implementations -----------------------------------------------------

async function handleOpen(argLen) {
  const path = decodePath(argLen);
  let dir, name;
  try {
    ({ dir, name } = await resolveParent(path, true));
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -errnoFor(err));
    return;
  }
  let fh;
  let createdNew = false;
  try {
    // First try without create to detect pre-existing files.
    try {
      fh = await dir.getFileHandle(name, { create: false });
    } catch (_) {
      fh = await dir.getFileHandle(name, { create: true });
      createdNew = true;
    }
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -errnoFor(err));
    return;
  }
  let sah;
  try {
    sah = await fh.createSyncAccessHandle();
  } catch (err) {
    // Clean up the empty file we just created if createSyncAccessHandle
    // failed (typically: file is locked by another handle somewhere).
    if (createdNew) {
      try { await dir.removeEntry(name); } catch (_) {}
    }
    Atomics.store(CTRL, S_RESULT, -EIO);
    return;
  }
  const id = nextFileId++;
  HANDLES.set(id, sah);
  FILE_PATHS.set(id, path);
  const size = sah.getSize();
  Atomics.store(CTRL, S_OFFSET_LO, size >>> 0);
  Atomics.store(CTRL, S_OFFSET_HI, Math.floor(size / 0x100000000) >>> 0);
  Atomics.store(CTRL, S_RESULT, id);

  invalidateDir(parentOf(path));
  cachePutStat(path, 2, size);
  // resolveParent may have auto-created intermediate dirs; invalidate each.
  let p = parentOf(path);
  while (p !== "/") {
    invalidateDir(parentOf(p));
    p = parentOf(p);
  }
}

function handleClose(fileId) {
  const sah = HANDLES.get(fileId);
  if (!sah) { Atomics.store(CTRL, S_RESULT, -EBADF); return; }
  try { sah.flush(); } catch (_) {}
  let finalSize = -1;
  try { finalSize = sah.getSize(); } catch (_) {}
  try { sah.close(); } catch (_) {}
  HANDLES.delete(fileId);
  const path = FILE_PATHS.get(fileId);
  FILE_PATHS.delete(fileId);
  if (path && finalSize >= 0) cacheSetSize(path, finalSize);
  Atomics.store(CTRL, S_RESULT, 0);
}

function handleRead(fileId, offset, length) {
  const sah = HANDLES.get(fileId);
  if (!sah) { Atomics.store(CTRL, S_RESULT, -EBADF); return; }
  if (length > DATA_SIZE) { Atomics.store(CTRL, S_RESULT, -EINVAL); return; }
  const view = new Uint8Array(SAB, DATA_OFFSET, length);
  let n;
  try {
    n = sah.read(view, { at: offset });
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -EIO);
    return;
  }
  Atomics.store(CTRL, S_RESULT, n);
}

function handleWrite(fileId, offset, length) {
  const sah = HANDLES.get(fileId);
  if (!sah) { Atomics.store(CTRL, S_RESULT, -EBADF); return; }
  if (length > DATA_SIZE) { Atomics.store(CTRL, S_RESULT, -EINVAL); return; }
  const view = new Uint8Array(SAB, DATA_OFFSET, length);
  let n;
  try {
    n = sah.write(view, { at: offset });
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -EIO);
    return;
  }
  Atomics.store(CTRL, S_RESULT, n);
  const path = FILE_PATHS.get(fileId);
  if (path) cacheUpdateSize(path, offset + n);
}

// Mixed WRITE + CLOSE batch.
//
// Wire format (data region at DATA_OFFSET):
//   [N * 20 bytes of entries] [packed data chunks for OP_WRITE entries]
//
// Each entry:
//   [op u32][fileId u32][offLo u32][offHi u32][length u32]  (all little-endian)
//
// For OP_WRITE: `length` bytes of data follow in the data section at the
// running cursor. For OP_CLOSE: `length` is 0 and no data is consumed.
//
// Control slots:
//   S_ARGLEN = N (entry count)
//   S_LENGTH = total bytes used (N*20 + sum of all OP_WRITE data lengths)
//
// Success: S_RESULT = N, S_LENGTH reused to return N (success count).
// Failure: S_RESULT = -errno, S_FILE_ID = index of failing entry,
//          S_LENGTH = number of successfully committed entries (0..failIdx).
// **Partial-commit semantic**: entries 0..S_LENGTH-1 are durable on disk.
// Callers must treat this as a hard disk error — there is no way to roll
// back. R surfaces this as a standard write error.
function handleWriteBatch(nEntries, totalBytes) {
  if (nEntries === 0) { Atomics.store(CTRL, S_RESULT, 0); return; }
  const headerBytes = nEntries * BATCH_ENTRY_SIZE;
  if (headerBytes > totalBytes || totalBytes > DATA_SIZE) {
    Atomics.store(CTRL, S_LENGTH, 0);
    Atomics.store(CTRL, S_RESULT, -EINVAL);
    return;
  }
  const hdr = new DataView(SAB, DATA_OFFSET, headerBytes);
  let dataCursor = headerBytes;

  for (let i = 0; i < nEntries; i++) {
    const base = i * BATCH_ENTRY_SIZE;
    const op     = hdr.getUint32(base + 0, true);
    const fileId = hdr.getUint32(base + 4, true);
    const offLo  = hdr.getUint32(base + 8, true);
    const offHi  = hdr.getUint32(base + 12, true);
    const length = hdr.getUint32(base + 16, true);
    const offset = offHi * 0x100000000 + offLo;

    const sah = HANDLES.get(fileId);

    if (op === OP_WRITE) {
      if (!sah) {
        Atomics.store(CTRL, S_FILE_ID, i);
        Atomics.store(CTRL, S_LENGTH, i);
        Atomics.store(CTRL, S_RESULT, -EBADF);
        return;
      }
      if (dataCursor + length > DATA_SIZE) {
        Atomics.store(CTRL, S_FILE_ID, i);
        Atomics.store(CTRL, S_LENGTH, i);
        Atomics.store(CTRL, S_RESULT, -EINVAL);
        return;
      }
      const view = new Uint8Array(SAB, DATA_OFFSET + dataCursor, length);
      let n;
      try {
        n = sah.write(view, { at: offset });
      } catch (err) {
        Atomics.store(CTRL, S_FILE_ID, i);
        Atomics.store(CTRL, S_LENGTH, i);
        Atomics.store(CTRL, S_RESULT, -EIO);
        return;
      }
      if (n < length) {
        Atomics.store(CTRL, S_FILE_ID, i);
        Atomics.store(CTRL, S_LENGTH, i);
        Atomics.store(CTRL, S_RESULT, -EIO);
        return;
      }
      const path = FILE_PATHS.get(fileId);
      if (path) cacheUpdateSize(path, offset + n);
      dataCursor += length;
    } else if (op === OP_CLOSE) {
      if (!sah) {
        Atomics.store(CTRL, S_FILE_ID, i);
        Atomics.store(CTRL, S_LENGTH, i);
        Atomics.store(CTRL, S_RESULT, -EBADF);
        return;
      }
      try { sah.flush(); } catch (_) {}
      let finalSize = -1;
      try { finalSize = sah.getSize(); } catch (_) {}
      try { sah.close(); } catch (_) {}
      HANDLES.delete(fileId);
      const path = FILE_PATHS.get(fileId);
      FILE_PATHS.delete(fileId);
      if (path && finalSize >= 0) cacheSetSize(path, finalSize);
    } else {
      // Unknown entry op
      Atomics.store(CTRL, S_FILE_ID, i);
      Atomics.store(CTRL, S_LENGTH, i);
      Atomics.store(CTRL, S_RESULT, -EINVAL);
      return;
    }
  }

  // All entries succeeded.
  lastBatchSize = nEntries;
  if (nEntries > maxBatchSize) maxBatchSize = nEntries;
  totalBatches++;
  totalBatchedOps += nEntries;
  // Bucket by power-of-2-ish ranges for readability: 1, 2, 3, 4-7, 8-15,
  // 16-31, 32-63, 64-127, 128-255, 256+. Stored as string keys for
  // straightforward JSON serialization.
  const bucket = nEntries <= 3 ? String(nEntries)
               : nEntries < 8   ? "4-7"
               : nEntries < 16  ? "8-15"
               : nEntries < 32  ? "16-31"
               : nEntries < 64  ? "32-63"
               : nEntries < 128 ? "64-127"
               : nEntries < 256 ? "128-255"
               :                  "256+";
  batchSizeHistogram[bucket] = (batchSizeHistogram[bucket] || 0) + 1;
  Atomics.store(CTRL, S_LENGTH, nEntries);
  Atomics.store(CTRL, S_RESULT, nEntries);
}

function handleGetSize(fileId) {
  const sah = HANDLES.get(fileId);
  if (!sah) { Atomics.store(CTRL, S_RESULT, -EBADF); return; }
  const size = sah.getSize();
  Atomics.store(CTRL, S_OFFSET_LO, size >>> 0);
  Atomics.store(CTRL, S_OFFSET_HI, Math.floor(size / 0x100000000) >>> 0);
  Atomics.store(CTRL, S_RESULT, 0);
}

function handleTruncate(fileId, newSize) {
  const sah = HANDLES.get(fileId);
  if (!sah) { Atomics.store(CTRL, S_RESULT, -EBADF); return; }
  try { sah.truncate(newSize); } catch (err) {
    Atomics.store(CTRL, S_RESULT, -EIO);
    return;
  }
  const path = FILE_PATHS.get(fileId);
  if (path) cacheSetSize(path, newSize);
  Atomics.store(CTRL, S_RESULT, 0);
}

function handleFlush(fileId) {
  const sah = HANDLES.get(fileId);
  if (!sah) { Atomics.store(CTRL, S_RESULT, -EBADF); return; }
  try { sah.flush(); } catch (err) {
    Atomics.store(CTRL, S_RESULT, -EIO);
    return;
  }
  Atomics.store(CTRL, S_RESULT, 0);
}

async function handleMkdir(argLen) {
  const path = decodePath(argLen);
  try {
    const { dir, name } = await resolveParent(path, true);
    await dir.getDirectoryHandle(name, { create: true });
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -errnoFor(err));
    return;
  }
  invalidateDir(parentOf(path));
  cachePutStat(path, 1, 0);
  let p = parentOf(path);
  while (p !== "/") {
    invalidateDir(parentOf(p));
    p = parentOf(p);
  }
  Atomics.store(CTRL, S_RESULT, 0);
}

async function handleUnlink(argLen) {
  const path = decodePath(argLen);
  try {
    const { dir, name } = await resolveParent(path, false);
    await dir.removeEntry(name);
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -errnoFor(err));
    return;
  }
  invalidatePath(path);
  Atomics.store(CTRL, S_RESULT, 0);
}

async function handleRmdir(argLen) {
  const path = decodePath(argLen);
  try {
    const { dir, name } = await resolveParent(path, false);
    await dir.removeEntry(name, { recursive: false });
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -errnoFor(err));
    return;
  }
  invalidatePath(path);
  DIR_CACHE.delete(path);
  Atomics.store(CTRL, S_RESULT, 0);
}

async function handleStat(argLen) {
  const path = decodePath(argLen);

  const cached = STAT_CACHE.get(path);
  if (cached) {
    statCacheHits++;
    Atomics.store(CTRL, S_OFFSET_LO, cached.size >>> 0);
    Atomics.store(CTRL, S_OFFSET_HI, Math.floor(cached.size / 0x100000000) >>> 0);
    Atomics.store(CTRL, S_LENGTH, cached.kind);
    Atomics.store(CTRL, S_RESULT, 0);
    return;
  }
  statCacheMisses++;

  const parent = parentOf(path);
  const parentEntries = DIR_CACHE.get(parent);
  if (parentEntries) {
    const e = parentEntries.get(basename(path));
    if (e) {
      if (e.kind === 1) {
        Atomics.store(CTRL, S_OFFSET_LO, 0);
        Atomics.store(CTRL, S_OFFSET_HI, 0);
        Atomics.store(CTRL, S_LENGTH, 1);
        Atomics.store(CTRL, S_RESULT, 0);
        STAT_CACHE.set(path, { kind: 1, size: 0 });
        capMap(STAT_CACHE, STAT_CACHE_LIMIT);
        return;
      } else if (e.kind === 2 && e.size >= 0) {
        Atomics.store(CTRL, S_OFFSET_LO, e.size >>> 0);
        Atomics.store(CTRL, S_OFFSET_HI, Math.floor(e.size / 0x100000000) >>> 0);
        Atomics.store(CTRL, S_LENGTH, 2);
        Atomics.store(CTRL, S_RESULT, 0);
        STAT_CACHE.set(path, { kind: 2, size: e.size });
        capMap(STAT_CACHE, STAT_CACHE_LIMIT);
        return;
      }
    } else {
      // Parent is cached and does NOT contain this name.
      // SINGLE-TAB ASSUMPTION: this negative cache would be stale if another
      // tab in the same origin created the path between our last readdir
      // and this stat. Documented limitation.
      Atomics.store(CTRL, S_RESULT, -ENOENT);
      return;
    }
  }

  try {
    const { dir, name } = await resolveParent(path, false);
    try {
      const fh = await dir.getFileHandle(name);
      const file = await fh.getFile();
      Atomics.store(CTRL, S_OFFSET_LO, file.size >>> 0);
      Atomics.store(CTRL, S_OFFSET_HI, Math.floor(file.size / 0x100000000) >>> 0);
      Atomics.store(CTRL, S_LENGTH, 2);
      Atomics.store(CTRL, S_RESULT, 0);
      cachePutStat(path, 2, file.size);
      return;
    } catch (_) {}
    try {
      await dir.getDirectoryHandle(name);
      Atomics.store(CTRL, S_OFFSET_LO, 0);
      Atomics.store(CTRL, S_OFFSET_HI, 0);
      Atomics.store(CTRL, S_LENGTH, 1);
      Atomics.store(CTRL, S_RESULT, 0);
      cachePutStat(path, 1, 0);
      return;
    } catch (_) {}
    Atomics.store(CTRL, S_RESULT, -ENOENT);
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -errnoFor(err));
  }
}

function handleGetStats() {
  const stats = globalThis.__opfsStats();
  const json = JSON.stringify(stats);
  const enc = textEncoder.encode(json);
  if (enc.length > DATA_SIZE) {
    Atomics.store(CTRL, S_RESULT, -EINVAL);
    return;
  }
  DATA_U8.set(enc, 0);
  Atomics.store(CTRL, S_LENGTH, enc.length);
  Atomics.store(CTRL, S_RESULT, 0);
}

async function handleReaddir(argLen) {
  const path = decodePath(argLen);

  let entries = DIR_CACHE.get(path);
  if (entries) {
    dirCacheHits++;
  } else {
    dirCacheMisses++;
    try {
      const dir = await resolveDir(path);
      entries = new Map();
      for await (const [name, handle] of dir.entries()) {
        const kind = handle.kind === "directory" ? 1 : 2;
        entries.set(name, { kind, size: -1 });
      }
      cachePutDir(path, entries);
    } catch (err) {
      Atomics.store(CTRL, S_RESULT, -errnoFor(err));
      return;
    }
  }

  let pos = 0;
  for (const name of entries.keys()) {
    const enc = textEncoder.encode(name + "\0");
    if (pos + enc.length > DATA_SIZE) {
      Atomics.store(CTRL, S_RESULT, -EINVAL);
      return;
    }
    DATA_U8.set(enc, pos);
    pos += enc.length;
  }
  Atomics.store(CTRL, S_LENGTH, pos);
  Atomics.store(CTRL, S_RESULT, 0);
}

async function handleRename(argLen) {
  const raw = decodePath(argLen);
  const nul = raw.indexOf("\0");
  if (nul < 0) { Atomics.store(CTRL, S_RESULT, -EINVAL); return; }
  const oldPath = raw.slice(0, nul);
  const newPath = raw.slice(nul + 1);

  try {
    const { dir: oldDir, name: oldName } = await resolveParent(oldPath, false);
    const { dir: newDir, name: newName } = await resolveParent(newPath, true);
    const fh = await oldDir.getFileHandle(oldName);

    if (typeof fh.move === "function") {
      await fh.move(newDir, newName);
    } else {
      const srcAccess = await fh.createSyncAccessHandle();
      const size = srcAccess.getSize();
      const buf = new Uint8Array(size);
      srcAccess.read(buf, { at: 0 });
      srcAccess.close();

      const destFh = await newDir.getFileHandle(newName, { create: true });
      const destAccess = await destFh.createSyncAccessHandle();
      destAccess.write(buf, { at: 0 });
      destAccess.truncate(size);
      destAccess.flush();
      destAccess.close();

      await oldDir.removeEntry(oldName);
    }
    invalidatePath(oldPath);
    invalidatePath(newPath);
    Atomics.store(CTRL, S_RESULT, 0);
  } catch (err) {
    Atomics.store(CTRL, S_RESULT, -errnoFor(err));
  }
}

// ---- Path helpers -----------------------------------------------------------

function decodePath(argLen) {
  const copy = new Uint8Array(DATA_U8.subarray(0, argLen));
  return textDecoder.decode(copy);
}

function splitPath(p) {
  return p.split("/").filter((s) => s.length > 0);
}

// Resolve an intermediate directory path to a FileSystemDirectoryHandle,
// caching each level in DIR_HANDLES. The longest cached prefix is reused;
// only the uncached tail does async getDirectoryHandle calls.
//
// For the untar pattern (many files under the same package directory),
// the first file populates the chain root → library → 4.5 → pkg. Files
// 2..N find pkg in the cache and skip the entire traversal.
async function resolveDirPath(dirPath, createDirs) {
  if (dirPath === "/" || dirPath === "") return ROOT;
  const cached = DIR_HANDLES.get(dirPath);
  if (cached) { dirHandleHits++; return cached; }
  dirHandleMisses++;

  // Walk from the deepest cached ancestor we can find.
  const parts = splitPath(dirPath);
  let acc = "";
  let startIdx = 0;
  let dir = ROOT;
  for (let i = parts.length; i > 0; i--) {
    const prefix = "/" + parts.slice(0, i).join("/");
    const h = DIR_HANDLES.get(prefix);
    if (h) {
      dir = h;
      acc = prefix;
      startIdx = i;
      break;
    }
  }
  for (let i = startIdx; i < parts.length; i++) {
    const part = parts[i];
    const next = acc + "/" + part;
    dir = await dir.getDirectoryHandle(part, { create: createDirs });
    DIR_HANDLES.set(next, dir);
    capMap(DIR_HANDLES, DIR_HANDLES_LIMIT);
    acc = next;
  }
  return dir;
}

async function resolveParent(path, createDirs) {
  const parts = splitPath(path);
  if (parts.length === 0) {
    const err = new Error("empty path"); err.code = "EINVAL"; throw err;
  }
  const name = parts.pop();
  const dirPath = "/" + parts.join("/");
  const dir = await resolveDirPath(dirPath === "/" ? "" : dirPath, createDirs);
  return { dir, name };
}

async function resolveDir(path) {
  return await resolveDirPath(path, false);
}

function errnoFor(err) {
  const name = err && err.name;
  if (name === "NotFoundError")      return ENOENT;
  if (name === "TypeMismatchError")  return EISDIR;
  if (name === "InvalidModificationError") return ENOTEMPTY;
  if (name === "NoModificationAllowedError") return EPERM;
  if (name === "SecurityError")      return EPERM;
  return EIO;
}
