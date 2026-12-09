/**
 * OPFS Bootstrap — Main-thread setup for the OPFS filesystem plugin.
 *
 * This script runs on the main thread BEFORE webR boots. It:
 *   1. Wraps the Worker constructor to capture webR's worker reference.
 *   2. Installs a message listener that catches 'opfs-init' messages
 *      carrying the SharedArrayBuffer from the webR worker.
 *   3. Defines the __opfs_create_opener() async factory that the webR
 *      worker calls (via syncRequest eval-await) to spawn the opener
 *      worker on the main thread and wait for it to be ready.
 *
 * In a webR PR, this logic would be integrated into channel-shared.ts
 * (for the SAB listener and worker reference) and webr-main.ts (for the
 * opener factory), eliminating the need for a separate bootstrap script
 * and the Worker constructor wrapping hack.
 *
 * Usage (standalone, before webR):
 *   <script src="opfs-bootstrap.js"></script>
 *   <script type="module">
 *     import { WebR } from "https://webr.r-wasm.org/latest/webr.mjs";
 *     const webR = new WebR();
 *     await webR.init();
 *     // Now OPFS.mount("/opfs") is available from R via eval_js
 *   </script>
 *
 * @param {string} openerUrl  URL to opfs-opener.js (or pass the source
 *   text via openerSrc to use a blob URL instead).
 * @param {string} [openerSrc]  Source text of opfs-opener.js. If provided,
 *   the opener is created from a blob URL (avoids cross-origin fetch).
 */

(function opfsBootstrap(globalThis) {
  "use strict";

  // ---- 1. Capture webR's worker reference ---------------------------------

  let webRWorkerRef = null;
  const _NativeWorker = globalThis.Worker;

  // webR creates its worker from a blob URL (cross-origin fetch -> Blob ->
  // new Worker(blob:...)). We capture the first Worker created, which is
  // webR's. In a PR, this hack is unnecessary — webR already has the ref.
  globalThis.Worker = class extends _NativeWorker {
    constructor(url, opts) {
      super(url, opts);
      if (!webRWorkerRef) {
        webRWorkerRef = this;
        // Install the SAB listener immediately.
        installSabListener(this);
      }
    }
  };

  // ---- 2. SAB listener ----------------------------------------------------

  let opfsSabResolve = null;
  const opfsSabReady = new Promise((resolve) => { opfsSabResolve = resolve; });

  function installSabListener(worker) {
    worker.addEventListener("message", (ev) => {
      if (ev.data && ev.data.type === "opfs-init" && ev.data.data && ev.data.data.sab) {
        const sab = ev.data.data.sab;
        sab.__subdir = ev.data.data.subdir;
        opfsSabResolve(sab);
      }
    });
  }

  // ---- 3. Opener factory --------------------------------------------------

  // Pre-loaded opener source (set by the app before mount, or fetched lazily).
  globalThis.__opfs_opener_src = null;

  globalThis.__opfs_create_opener = async function () {
    const sab = await opfsSabReady;
    const S_BOOT = 8;
    const S_PROGRESS = 9;

    // Create the opener worker on the main thread (a REAL worker, not
    // webR's proxy).
    let workerUrl;
    if (globalThis.__opfs_opener_src) {
      const blob = new Blob([globalThis.__opfs_opener_src], { type: "application/javascript" });
      workerUrl = URL.createObjectURL(blob);
    } else {
      throw new Error("OPFS: opener source not provided. Set globalThis.__opfs_opener_src before mounting.");
    }

    const opener = new _NativeWorker(workerUrl, { name: "opfs-opener" });
    opener.postMessage({ type: "init", sab, subdir: sab.__subdir || null });

    // Wait for the opener to finish its async bootstrap.
    const ctrl = new Int32Array(sab, 0, 64);
    const deadline = Date.now() + 15000;

    await new Promise((resolve, reject) => {
      const check = () => {
        const boot = Atomics.load(ctrl, S_BOOT);
        if (boot === 1) { resolve(); return; }
        if (boot < 0 || Date.now() > deadline) {
          const progress = Atomics.load(ctrl, S_PROGRESS) | 0;
          reject(new Error("OPFS opener failed: boot=" + boot + " progress=" + progress));
          return;
        }
        setTimeout(check, 50);
      };
      check();
    });

    return "ready";
  };

})(globalThis);
