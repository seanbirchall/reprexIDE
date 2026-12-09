/**
 * OPFS Emscripten Filesystem Plugin for webR
 *
 * v2 optimizations:
 *   - Opener-side DIR_CACHE and STAT_CACHE (see opfs-opener.js) cut redundant
 *     async OPFS lookups during library() loads and package metadata probes.
 *   - Plugin-side write batching: consecutive small writes are queued and
 *     flushed in one OP_WRITE_BATCH round-trip, cutting untar IPC overhead
 *     roughly N:1 where N is the number of small writes that batch together.
 *
 * Registers a custom Emscripten filesystem type backed by the browser's
 * Origin Private File System (OPFS). All file I/O is proxied to a dedicated
 * "opener" Web Worker that owns FileSystemSyncAccessHandles, communicating
 * via a SharedArrayBuffer + Atomics protocol.
 */

"use strict";

(function installOpfsFs(Module) {
  const FS = Module.FS;

  const E = {
    NOENT: 44, EXIST: 20, ISDIR: 31, NOTDIR: 54,
    IO: 29, INVAL: 28, NOSPC: 51, PERM: 63, BADF: 8,
  };

  const S_STATE = 0, S_OPCODE = 1, S_FILE_ID = 2, S_OFFSET_LO = 3,
        S_OFFSET_HI = 4, S_LENGTH = 5, S_RESULT = 6, S_ARGLEN = 7,
        S_BOOT = 8, S_PROGRESS = 9;

  const OP_OPEN = 1, OP_CLOSE = 2, OP_READ = 3, OP_WRITE = 4,
        OP_GETSIZE = 5, OP_TRUNCATE = 6, OP_MKDIR = 7, OP_UNLINK = 8,
        OP_STAT = 9, OP_READDIR = 10, OP_FLUSH = 11, OP_RMDIR = 12,
        OP_RENAME = 13, OP_WRITE_BATCH = 14, OP_GET_STATS = 15;

  const DATA_OFFSET = 256;
  const DEFAULT_SAB_BYTES = 1 << 20; // 1 MB

  const POSIX_TO_EM = {
    1: 63, 2: 44, 5: 29, 9: 8, 17: 20,
    20: 54, 21: 31, 22: 28, 28: 51, 39: 55,
  };

  const PROGRESS_LABELS = {
    0: "opener never ran", 1: "spawn requested, opener not yet running",
    2: "init received", 3: "SAB wired", 4: "awaiting getDirectory()",
    5: "got root", 6: "subdir done", 7: "flipping S_BOOT", 8: "ready",
    [-1]: "SAB invalid", [-2]: "getDirectory unavailable",
    [-3]: "getDirectory rejected", [-4]: "subdir rejected", [-5]: "unknown error",
  };

  // ---- Write-batching tunables --------------------------------------------
  //
  // A batch is a queue of mixed WRITE and CLOSE entries, flushed to the
  // opener as one OP_WRITE_BATCH round-trip. Writes smaller than
  // BATCH_CHUNK_LIMIT queue up; larger writes bypass batching. CLOSE ops
  // always queue (they're tiny). The batch flushes when:
  //   - byte budget or max-entry count would be exceeded
  //   - any non-batch op happens (stat, read, open, readdir, ...)
  //   - unmount is called
  //
  // Each batch entry is 20 bytes: [op u32][fileId u32][offLo u32][offHi u32][length u32].
  // For OP_WRITE entries, `length` bytes of data follow in the data region
  // after all headers. For OP_CLOSE entries, length = 0 and no data is consumed.
  //
  // Deferring CLOSE into the batch is the single biggest untar win: without
  // it, stream_ops.close always triggers a flush and batch size drops to 1
  // per file. With it, a typical package-install pattern
  // (open → write → close → open → write → close → ...) yields batch size 2
  // per file: the close of file N and the writes of file N+1 share one flush
  // at the next open().
  const BATCH_ENTRY_SIZE  = 20;
  const BATCH_OP_WRITE    = 4;
  const BATCH_OP_CLOSE    = 2;
  const BATCH_CHUNK_LIMIT = 64 * 1024;   // per-write eligibility threshold
  const BATCH_MAX_ENTRIES = 512;          // cap on tuples per flush
  const BATCH_BYTE_BUDGET_FRAC = 0.75;    // of dataCapacity

  // ---- Bridge state -------------------------------------------------------

  let sab = null, ctrl = null, dataView = null, dataCapacity = 0;
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder("utf-8");

  // Pending batch queue. Each entry is either:
  //   {op: BATCH_OP_WRITE, fileId, offset, data: Uint8Array}  (data is a copy)
  //   {op: BATCH_OP_CLOSE, fileId}
  const pendingBatch = [];
  let pendingBytes = 0;

  // Telemetry
  let _lastBatchSize = 0;
  let _maxBatchSize = 0;
  let _totalBatches = 0;
  let _totalBatchedOps = 0;

  function batchByteBudget() {
    return Math.floor(dataCapacity * BATCH_BYTE_BUDGET_FRAC);
  }

  // ---- SAB IPC ------------------------------------------------------------
  //
  // `_internal = true` suppresses the auto-flush to prevent recursion when
  // flushPendingWrites() itself calls sabCall(OP_WRITE_BATCH).

  function sabCall(op, opts = {}, _internal = false) {
    if (!ctrl) throw new FS.ErrnoError(E.IO);
    // Callers that populate the data region (paths, payload bytes) MUST
    // call maybeFlushBatch() BEFORE writing those args — otherwise the
    // flush would clobber them. sabCall itself deliberately does NOT
    // auto-flush here: by the time we're called, the data region already
    // contains the caller's args, and flushing now would overwrite them.
    // The one exception is `_internal` (from flushPendingBatch itself),
    // which already knows the data region is its own.
    const { fileId = 0, offset = 0, length = 0, argLen = 0 } = opts;
    Atomics.store(ctrl, S_OPCODE, op);
    Atomics.store(ctrl, S_FILE_ID, fileId);
    Atomics.store(ctrl, S_OFFSET_LO, offset >>> 0);
    Atomics.store(ctrl, S_OFFSET_HI, Math.floor(offset / 0x100000000) >>> 0);
    Atomics.store(ctrl, S_LENGTH, length);
    Atomics.store(ctrl, S_ARGLEN, argLen);
    Atomics.store(ctrl, S_RESULT, 0);
    Atomics.store(ctrl, S_STATE, 1);
    Atomics.notify(ctrl, S_STATE);
    while (Atomics.load(ctrl, S_STATE) !== 2) Atomics.wait(ctrl, S_STATE, 1);
    const result = Atomics.load(ctrl, S_RESULT) | 0;
    Atomics.store(ctrl, S_STATE, 0);
    if (result < 0) throw new FS.ErrnoError(POSIX_TO_EM[-result] || -result);
    return result;
  }

  // Pack the pending batch (WRITE and CLOSE entries, in order) into the SAB
  // and send one OP_WRITE_BATCH.
  function flushPendingBatch() {
    if (pendingBatch.length === 0) return;
    const n = pendingBatch.length;
    const headerBytes = n * BATCH_ENTRY_SIZE;
    const hdrView = new DataView(sab, DATA_OFFSET, headerBytes);
    let dataCursor = headerBytes;
    for (let i = 0; i < n; i++) {
      const e = pendingBatch[i];
      const base = i * BATCH_ENTRY_SIZE;
      hdrView.setUint32(base + 0, e.op, true);
      hdrView.setUint32(base + 4, e.fileId, true);
      if (e.op === BATCH_OP_WRITE) {
        hdrView.setUint32(base + 8,  e.offset >>> 0, true);
        hdrView.setUint32(base + 12, Math.floor(e.offset / 0x100000000) >>> 0, true);
        hdrView.setUint32(base + 16, e.data.byteLength, true);
      } else {
        // CLOSE: zero out offset and length fields
        hdrView.setUint32(base + 8,  0, true);
        hdrView.setUint32(base + 12, 0, true);
        hdrView.setUint32(base + 16, 0, true);
      }
    }
    // Pack data chunks (only from WRITE entries) in entry order.
    for (let i = 0; i < n; i++) {
      const e = pendingBatch[i];
      if (e.op === BATCH_OP_WRITE) {
        dataView.set(e.data, dataCursor);
        dataCursor += e.data.byteLength;
      }
    }
    // Telemetry + reset before sabCall(_internal=true)
    _lastBatchSize = n;
    if (n > _maxBatchSize) _maxBatchSize = n;
    _totalBatches++;
    _totalBatchedOps += n;
    pendingBatch.length = 0;
    pendingBytes = 0;
    sabCall(OP_WRITE_BATCH, { length: dataCursor, argLen: n }, true);
  }

  // Flush pending batch. All call sites that are about to write args into
  // the data region MUST invoke this first — otherwise the flush would
  // clobber the just-written args. putPathArg() does this for path-based
  // ops; rename/write data callers must call maybeFlushBatch() themselves.
  function maybeFlushBatch() {
    if (pendingBatch.length > 0) flushPendingBatch();
  }

  function putPathArg(path) {
    // Flush BEFORE writing the path: the flush reuses the data region for
    // its headers+data, so any args must be written after it.
    maybeFlushBatch();
    const enc = textEncoder.encode(path);
    if (enc.length > dataCapacity) throw new FS.ErrnoError(E.INVAL);
    dataView.set(enc, 0);
    return enc.length;
  }

  // ---- Inode helpers ------------------------------------------------------

  function makeNode(parent, name, mode, rdev) {
    const node = FS.createNode(parent, name, mode, rdev);
    node.node_ops = OPFS_FS.node_ops;
    node.stream_ops = OPFS_FS.stream_ops;
    node.opfs = { path: nodeAbsPath(parent, name), fileId: 0, refcount: 0, size: 0 };
    return node;
  }

  function nodeAbsPath(parent, name) {
    if (!parent) return "/";
    const p = parent.opfs ? parent.opfs.path : "/";
    return (p === "/" ? "" : p) + "/" + name;
  }

  function relPath(node) {
    const mp = OPFS_FS._mountpoint;
    const full = node.opfs.path;
    if (full === mp) return "/";
    if (full.startsWith(mp + "/")) return full.slice(mp.length);
    return full;
  }

  function joinRel(parent, name) {
    const mp = OPFS_FS._mountpoint;
    const full = parent.opfs.path;
    const rel = (full === mp) ? "/" : full.slice(mp.length);
    return (rel === "/" ? "/" : rel + "/") + name;
  }

  function isDir(mode) { return (mode & 0o170000) === 0o040000; }
  function isFile(mode) { return (mode & 0o170000) === 0o100000; }

  function openBackingFile(node) {
    const argLen = putPathArg(relPath(node));
    const id = sabCall(OP_OPEN, { argLen });
    node.opfs.fileId = id;
    const lo = Atomics.load(ctrl, S_OFFSET_LO) >>> 0;
    const hi = Atomics.load(ctrl, S_OFFSET_HI) >>> 0;
    node.opfs.size = hi * 0x100000000 + lo;
  }

  // ---- Custom FS type -----------------------------------------------------

  const OPFS_FS = {
    _mountpoint: null,

    mount(mountOpts) {
      OPFS_FS._mountpoint = mountOpts.mountpoint;
      const root = makeNode(null, mountOpts.mountpoint, 0o040000 | 0o777, 0);
      root.opfs.path = mountOpts.mountpoint;
      return root;
    },

    node_ops: {
      getattr(node) {
        let size = isFile(node.mode) ? node.opfs.size : 4096;
        if (isFile(node.mode) && node.opfs.fileId) {
          // The file is currently open in the opener — flush any pending
          // batch so sah.getSize() reflects the latest writes/closes.
          maybeFlushBatch();
          sabCall(OP_GETSIZE, { fileId: node.opfs.fileId });
          const lo = Atomics.load(ctrl, S_OFFSET_LO) >>> 0;
          const hi = Atomics.load(ctrl, S_OFFSET_HI) >>> 0;
          size = node.opfs.size = hi * 0x100000000 + lo;
        }
        return {
          dev: 1, ino: node.id, mode: node.mode, nlink: 1,
          uid: 0, gid: 0, rdev: 0, size,
          atime: new Date(), mtime: new Date(), ctime: new Date(),
          blksize: 4096, blocks: Math.ceil(size / 4096),
        };
      },

      setattr(node, attr) {
        if (attr.mode !== undefined) node.mode = attr.mode;
        if (attr.size !== undefined && isFile(node.mode)) {
          if (!node.opfs.fileId) openBackingFile(node);
          maybeFlushBatch();  // truncate must see prior writes
          sabCall(OP_TRUNCATE, { fileId: node.opfs.fileId, offset: attr.size });
          node.opfs.size = attr.size;
        }
      },

      lookup(parent, name) {
        const childPath = joinRel(parent, name);
        const argLen = putPathArg(childPath);
        sabCall(OP_STAT, { argLen });
        const kind = Atomics.load(ctrl, S_LENGTH);
        const lo = Atomics.load(ctrl, S_OFFSET_LO) >>> 0;
        const hi = Atomics.load(ctrl, S_OFFSET_HI) >>> 0;
        const mode = (kind === 1) ? (0o040000 | 0o777) : (0o100000 | 0o666);
        const node = makeNode(parent, name, mode, 0);
        if (kind === 2) node.opfs.size = hi * 0x100000000 + lo;
        return node;
      },

      mknod(parent, name, mode, rdev) {
        const node = makeNode(parent, name, mode, rdev);
        if (isDir(mode)) {
          const argLen = putPathArg(relPath(node));
          sabCall(OP_MKDIR, { argLen });
        }
        return node;
      },

      rename(oldNode, newParent, newName) {
        maybeFlushBatch();  // before writing args into data region
        const oldRel = relPath(oldNode);
        const newRel = joinRel(newParent, newName);
        const encoded = textEncoder.encode(oldRel + "\0" + newRel);
        if (encoded.length > dataCapacity) throw new FS.ErrnoError(E.INVAL);
        dataView.set(encoded, 0);
        sabCall(OP_RENAME, { argLen: encoded.length });
      },

      unlink(parent, name) { sabCall(OP_UNLINK, { argLen: putPathArg(joinRel(parent, name)) }); },
      rmdir(parent, name) { sabCall(OP_RMDIR, { argLen: putPathArg(joinRel(parent, name)) }); },

      readdir(node) {
        sabCall(OP_READDIR, { argLen: putPathArg(relPath(node)) });
        const bytes = Atomics.load(ctrl, S_LENGTH) >>> 0;
        const copy = new Uint8Array(dataView.subarray(0, bytes));
        const raw = textDecoder.decode(copy);
        return [".", "..", ...raw.split("\0").filter(Boolean)];
      },

      symlink() { throw new FS.ErrnoError(E.PERM); },
      readlink() { throw new FS.ErrnoError(E.INVAL); },
    },

    stream_ops: {
      open(stream) {
        if (!isFile(stream.node.mode)) return;
        if (!stream.node.opfs.fileId) openBackingFile(stream.node);
        stream.node.opfs.refcount++;
      },

      close(stream) {
        if (!isFile(stream.node.mode)) return;
        if (--stream.node.opfs.refcount > 0 || !stream.node.opfs.fileId) return;

        const fid = stream.node.opfs.fileId;
        stream.node.opfs.fileId = 0;
        stream.node.opfs.refcount = 0;

        // Queue a CLOSE entry into the current batch rather than firing an
        // immediate OP_CLOSE round-trip. This is the key deferral that lets
        // untar's open→write→close→open→write→close pattern actually batch:
        // the close of file N and the writes of file N+1 share one flush at
        // the next open().
        //
        // Correctness: any subsequent non-batch op (including the opener's
        // fileId-based ops like OP_GETSIZE/OP_TRUNCATE) will auto-flush the
        // batch first via sabCall. The close must happen before any such op
        // on the closed fileId, which sabCall guarantees because flush runs
        // before the new op is dispatched.
        //
        // If the batch would overflow with one more entry, flush first.
        if (pendingBatch.length + 1 > BATCH_MAX_ENTRIES
            || pendingBytes + (pendingBatch.length + 1) * BATCH_ENTRY_SIZE > batchByteBudget())
        {
          flushPendingBatch();
        }
        pendingBatch.push({ op: BATCH_OP_CLOSE, fileId: fid });
      },

      read(stream, buffer, offset, length, position) {
        const node = stream.node;
        if (!node.opfs.fileId) openBackingFile(node);
        // Reads must see the latest writes — flush before reading. Also
        // required because the opener writes into the data region on
        // OP_READ, and a pending batch would share that region.
        maybeFlushBatch();
        let total = 0;
        while (total < length) {
          const chunk = Math.min(length - total, dataCapacity);
          const n = sabCall(OP_READ, { fileId: node.opfs.fileId, offset: position + total, length: chunk });
          if (n <= 0) break;
          buffer.set(dataView.subarray(0, n), offset + total);
          total += n;
          if (n < chunk) break;
        }
        return total;
      },

      write(stream, buffer, offset, length, position) {
        const node = stream.node;
        if (!node.opfs.fileId) openBackingFile(node);

        // Batching path: small enough to batch, and joining the batch won't
        // blow the byte or entry budget. Copy the bytes out of the WASM
        // heap view because the heap can grow (invalidating the view)
        // before the batch flushes.
        if (length <= BATCH_CHUNK_LIMIT
            && pendingBatch.length < BATCH_MAX_ENTRIES
            && pendingBytes + length + (pendingBatch.length + 1) * BATCH_ENTRY_SIZE < batchByteBudget())
        {
          const copy = new Uint8Array(length);
          copy.set(buffer.subarray(offset, offset + length));
          pendingBatch.push({ op: BATCH_OP_WRITE, fileId: node.opfs.fileId, offset: position, data: copy });
          pendingBytes += length;
          const end = position + length;
          if (end > node.opfs.size) node.opfs.size = end;
          return length;
        }

        // Large write (or batch would overflow): flush the batch first
        // (must happen BEFORE we start copying chunks into the data
        // region, since the flush reuses that region). Then do the
        // current write via the normal OP_WRITE path with chunked
        // auto-splitting for anything exceeding the SAB data region.
        maybeFlushBatch();

        let total = 0;
        while (total < length) {
          const chunk = Math.min(length - total, dataCapacity);
          dataView.set(buffer.subarray(offset + total, offset + total + chunk), 0);
          const n = sabCall(OP_WRITE, {
            fileId: node.opfs.fileId,
            offset: position + total,
            length: chunk,
          });
          if (n <= 0) break;
          total += n;
        }
        if (position + total > node.opfs.size) node.opfs.size = position + total;
        return total;
      },

      llseek(stream, offset, whence) {
        let position;
        if (whence === 0) position = offset;
        else if (whence === 1) position = stream.position + offset;
        else if (whence === 2) {
          if (stream.node.opfs.fileId) {
            maybeFlushBatch();  // size must include any queued writes
            sabCall(OP_GETSIZE, { fileId: stream.node.opfs.fileId });
            const lo = Atomics.load(ctrl, S_OFFSET_LO) >>> 0;
            const hi = Atomics.load(ctrl, S_OFFSET_HI) >>> 0;
            stream.node.opfs.size = hi * 0x100000000 + lo;
          }
          position = stream.node.opfs.size + offset;
        } else throw new FS.ErrnoError(E.INVAL);
        if (position < 0) throw new FS.ErrnoError(E.INVAL);
        return position;
      },
    },
  };

  // ---- Public mount API ---------------------------------------------------

  globalThis.OPFS = {
    mount(mountpoint, opts = {}) {
      if (sab) throw new Error("OPFS: already mounted");

      const sabBytes = opts.sabBytes || DEFAULT_SAB_BYTES;
      sab = new SharedArrayBuffer(sabBytes);
      ctrl = new Int32Array(sab, 0, 64);
      dataView = new Uint8Array(sab, DATA_OFFSET, sabBytes - DATA_OFFSET);
      dataCapacity = dataView.byteLength;
      Atomics.store(ctrl, S_PROGRESS, 1);

      self.postMessage({ type: 'opfs-init', data: { sab, subdir: opts.subdir || null } });

      const chan = Module.webr.channel;
      const response = chan.syncRequest({
        type: 'eval-await',
        data: '(async () => { return await globalThis.__opfs_create_opener(); })()',
      });

      if (response?.data?.error) {
        throw new Error("OPFS: main-thread setup failed: " + response.data.error);
      }

      const boot = Atomics.load(ctrl, S_BOOT);
      if (boot !== 1) {
        const p = Atomics.load(ctrl, S_PROGRESS) | 0;
        throw new Error("OPFS: opener not ready. stage=" + p + " — " + (PROGRESS_LABELS[p] || "unknown"));
      }

      try { FS.mkdir(mountpoint); } catch (_) {}
      FS.mount(OPFS_FS, { mountpoint }, mountpoint);
      return { mountpoint };
    },

    unmount(mountpoint) {
      if (pendingBatch.length > 0) flushPendingBatch();
      try { FS.unmount(mountpoint); } catch (_) {}
      sab = ctrl = dataView = null;
      dataCapacity = 0;
    },

    // Explicitly flush any pending batched writes/closes to disk. Call
    // from R via `webr::eval_js("OPFS._flush()")` whenever you need
    // durability guarantees — e.g., before the tab may be closed or to
    // make pending data visible to cross-tab OPFS observers.
    //
    // **Durability note**: Without an explicit flush, the standard R ops
    // (read, open, stat via lookup) trigger flushes as a side effect, so
    // consecutive R code sees consistent state. But if R writes and then
    // the browser tab closes before any subsequent R op, pending batch
    // entries are lost. Apps that write important data should either
    // (a) follow with an op that flushes (even `list.files` on an
    // unrelated dir will do it via lookup), or (b) call `OPFS._flush()`
    // explicitly.
    _flush() {
      maybeFlushBatch();
    },

    // Telemetry — observable at runtime so we can measure real batch
    // distributions during untar. Call from the main thread via webR:
    //   webr::eval_js("JSON.stringify(OPFS._stats())")
    // Merges plugin-side batch stats with opener-side cache counters.
    _stats() {
      // Fetch opener-side stats via OP_GET_STATS (returns JSON in data region).
      let openerStats = null;
      try {
        maybeFlushBatch();
        sabCall(OP_GET_STATS, {});
        const bytes = Atomics.load(ctrl, S_LENGTH) >>> 0;
        const copy = new Uint8Array(dataView.subarray(0, bytes));
        openerStats = JSON.parse(textDecoder.decode(copy));
      } catch (e) { openerStats = { error: String(e) }; }
      return {
        plugin: {
          pendingEntries:  pendingBatch.length,
          pendingBytes:    pendingBytes,
          lastBatchSize:   _lastBatchSize,
          maxBatchSize:    _maxBatchSize,
          totalBatches:    _totalBatches,
          totalBatchedOps: _totalBatchedOps,
          avgBatchSize:    _totalBatches ? (_totalBatchedOps / _totalBatches).toFixed(2) : "0",
        },
        opener: openerStats,
      };
    },
  };

})(typeof Module !== "undefined" ? Module : globalThis.Module);
