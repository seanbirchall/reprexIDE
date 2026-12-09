/**
 * Console Module (reprex.org)
 *
 * Wraps the sandboxed webR console iframe on console.scrapeable.com
 * using ConsoleClient for postMessage communication.
 *
 * Also manages the viewer iframe on viewer.scrapeable.com for
 * rendering plots, widgets, and data views (editor mode).
 *
 * And the output iframe on output.scrapeable.com for
 * rendering all R output in chat mode.
 */

import { w2layout } from "/lib/js/w2ui.js";
import { ConsoleClient } from "./console-client.js";
import { handleSandboxResponse } from "./editor_view_session.js";
import { markPendingSync } from "./editor-client.js";
import { CompletionBridge } from "./completion-bridge.js";

const uiTop = `
  <div class="header-panel">
    <span class="header-panel-text">R Console</span>
    <div class="header-panel-flex">
      <button id="console-interrupt" class="button-icon interrupt-btn" title="Interrupt R (Ctrl+C)" disabled>
        <i class="fa-solid fa-stop"></i>
      </button>
      <button id="console-clear" class="button-icon" title="Clear Console">
        <i class="fa-solid fa-broom"></i>
      </button>
      <button id="console-copy" class="button-icon" title="Copy Console">
        <i class="fa-solid fa-copy"></i>
      </button>
    </div>
  </div>
`;

// Console client instance
let consoleClient = null;
let isReady = false;
let webRReady = false;
let initInProgress = false;

// Completion bridge instance
let completionBridge = null;

// We create and own the iframe - ConsoleClient just uses it
let iframeElement = null;

// Event handlers
let onPlotHandler = null;
let onViewHandler = null;
let onHtmlHandler = null;
let onSessionRefreshHandler = null;
let onReadyHandlers = [];
let onWebRReadyHandlers = [];
let onErrorHandler = null;

// Viewer event handlers
let onViewerReadyHandler = null;
let onPlotRenderedHandler = null;
let onWidgetRenderedHandler = null;
let onDataRenderedHandler = null;
let onViewerClearedHandler = null;

// Output event handlers (chat mode)
let onOutputReadyHandler = null;

function getSandboxUrl() {
  const hostname = window.location.hostname;
  const isLocal = hostname === "127.0.0.1" || hostname === "localhost";
  let base = isLocal ? "http://127.0.0.1:8081" : "__CONSOLE_ORIGIN__";

  const params = [];
  // Opt-in flag for OPFS-backed .libPaths(). Setting lives in localStorage
  // on reprex.org; console.scrapeable.com reads it from the URL on boot.
  if (localStorage.getItem("reprex_persist_library") === "on") {
    params.push("persistLibrary=on");
  }

  return params.length ? `${base}?${params.join("&")}` : base;
}

function getViewerUrl() {
  const hostname = window.location.hostname;
  if (hostname === "127.0.0.1" || hostname === "localhost") {
    return "http://127.0.0.1:8082";
  }
  return "__VIEWER_ORIGIN__";
}

function getOutputUrl() {
  const hostname = window.location.hostname;
  if (hostname === "127.0.0.1" || hostname === "localhost") {
    return "http://127.0.0.1:8083";
  }
  return "__OUTPUT_ORIGIN__";
}

/**
 * Get or create the iframe element
 */
function getOrCreateIframe() {
  if (iframeElement) {
    return iframeElement;
  }

  iframeElement = document.createElement("iframe");
  iframeElement.src = getSandboxUrl();
  iframeElement.style.width = "100%";
  iframeElement.style.height = "98%";
  iframeElement.style.border = "none";
  iframeElement.id = "console-iframe";
  iframeElement.allow = "cross-origin-isolated";

  return iframeElement;
}

/**
 * Ensure iframe is in the panel content area
 */
function ensureIframeInPanel() {
  const mainPanel = Console.el("main");
  if (!mainPanel) {
    console.warn("Main panel not found");
    return false;
  }

  const contentArea =
    mainPanel.querySelector('[data-role="panel-content"]') || mainPanel;
  const iframe = getOrCreateIframe();

  if (iframe.parentNode === contentArea) {
    return true;
  }

  contentArea.appendChild(iframe);
  return true;
}

/**
 * Get the viewer container element
 * Returns null if not yet in DOM - ConsoleClient handles this gracefully
 */
function getViewerContainer() {
  const container = document.getElementById("viewer-output-container");
  return container;
}

/**
 * Get the output container element (for chat mode)
 * Returns null if not yet in DOM - ConsoleClient handles this gracefully
 */
function getOutputContainer() {
  const container = document.getElementById("output-container");
  return container;
}

// Create Console layout
export const Console = new w2layout({
  name: "console",
  padding: 2,
  panels: [
    {
      type: "top",
      size: 30,
      resizable: false,
      html: uiTop,
      overflow: "hidden",
    },
    {
      type: "main",
      // No html - we manage the iframe ourselves
    },
  ],
  onRender(event) {
    event.done(() => {
      const copy = document.getElementById("console-copy");
      if (copy) copy.onclick = copyTerminalContent;

      const clear = document.getElementById("console-clear");
      if (clear) clear.onclick = clearConsole;

      const interrupt = document.getElementById("console-interrupt");
      if (interrupt) interrupt.onclick = interruptExecution;

      // Initialize console client if not already done
      // (this also ensures the iframe is in the panel)
      if (!consoleClient && !initInProgress) {
        initConsoleClient();
      } else if (consoleClient) {
        // Re-renders: ensure iframe is still in the panel
        ensureIframeInPanel();
      }
    });
  },
  onResize(event) {
    event.done(() => {
      // Iframe handles its own resizing
    });
  },
});

/**
 * Initialize the console client
 */
async function initConsoleClient() {
  if (initInProgress) {
    return;
  }

  if (consoleClient) {
    return;
  }

  initInProgress = true;

  if (!ensureIframeInPanel()) {
    console.error("Could not place iframe in panel");
    initInProgress = false;
    return;
  }

  const iframe = getOrCreateIframe();
  const viewerContainer = getViewerContainer();
  const outputContainer = getOutputContainer();

  consoleClient = new ConsoleClient({
    // Start in editor mode
    mode: "editor",

    // Console iframe config
    iframe: iframe,
    sandboxUrl: getSandboxUrl(),

    // Viewer iframe config - ConsoleClient will create the iframe
    viewerContainer: viewerContainer,
    viewerUrl: getViewerUrl(),

    // Output iframe config (for chat mode) - lazy init
    outputContainer: outputContainer,
    outputUrl: getOutputUrl(),

    // Console event handlers
    onReady: () => {
      isReady = true;
      initInProgress = false;
      onReadyHandlers.forEach((h) => h());
    },

    onStdout: (data) => {},
    onStderr: (data) => {},
    onPrompt: (data) => {
      if (!webRReady) {
        webRReady = true;

        // Initialize completion bridge now that WebR is ready
        completionBridge = new CompletionBridge(consoleClient);
        completionBridge.init();

        onWebRReadyHandlers.forEach((h) => h());
      }

      // Mark completions idle after each prompt (code finished executing)
      if (completionBridge) {
        completionBridge.setBusy(false);
        completionBridge.invalidateRuntimeCache();
      }
      setInterruptState(false);
    },

    // These legacy handlers fire BEFORE routing to viewer
    // Useful if you need to intercept or log
    onPlot: (dataUrl, width, height) => {
      onPlotHandler?.(dataUrl, width, height);
    },

    onView: (data, title) => {
      onViewHandler?.(data, title);
    },

    onHtml: (content) => {
      onHtmlHandler?.(content);
    },

    onPager: (content) => {},

    onSessionRefresh: (data) => {
      if (data) {
        handleSandboxResponse(data);
      }
      onSessionRefreshHandler?.(data);
    },

    onSessionMessage: (message) => {
      handleSandboxResponse(message);
    },

    onError: (message) => {
      console.error("Console error:", message);
      onErrorHandler?.(message);
    },

    onClosed: () => {
      console.warn("Console session closed");
      isReady = false;
    },

    // Viewer event handlers (editor mode)
    onViewerReady: () => {
      onViewerReadyHandler?.();
    },

    onPlotRendered: () => {
      onPlotRenderedHandler?.();
    },

    onWidgetRendered: () => {
      onWidgetRenderedHandler?.();
    },

    onDataRendered: () => {
      onDataRenderedHandler?.();
    },

    onViewerCleared: () => {
      onViewerClearedHandler?.();
    },

    onViewerError: (message) => {
      console.error("Viewer error:", message);
    },

    // Output event handlers (chat mode)
    onOutputReady: () => {
      onOutputReadyHandler?.();
    },

    onOutputError: (message) => {
      console.error("Output error:", message);
    },
  });

  // Listen for mode changes from header
  document.addEventListener("mode:change", handleModeChange);

  try {
    await consoleClient.init();
  } catch (error) {
    console.error("Failed to initialize console:", error);
    initInProgress = false;
    onErrorHandler?.("Failed to initialize R console: " + error.message);
  }
}

/**
 * Handle mode changes from header
 */
function handleModeChange(event) {
  const { mode } = event.detail;

  if (!consoleClient) {
    console.warn("Mode change received but consoleClient not ready");
    return;
  }

  consoleClient.setMode(mode);

  // Lazy-init output iframe when first entering chat mode
  if (mode === "chat" && !consoleClient.isOutputReady) {
    // Check if we have a container now (might not have existed at init time)
    if (!consoleClient.outputContainer) {
      const container = getOutputContainer();
      if (container) {
        consoleClient.outputContainer = container;
      }
    }

    consoleClient.initOutput().catch((err) => {
      console.warn("Failed to init output:", err);
    });
  }
}

// ============ Public API ============

export async function executeFromEditor(code) {
  if (!consoleClient?.ready) {
    console.warn("Console not ready");
    onErrorHandler?.("R console not ready. Please wait for initialization.");
    return;
  }

  // Mark that we want to sync back after execution completes
  // (syncBeforeRun is called by the caller — editor_edit.js — before this)
  markPendingSync();

  // Mark completions busy while code is executing
  if (completionBridge) {
    completionBridge.setBusy(true);
  }
  setInterruptState(true);

  consoleClient.execute(code);

  // Prewarm completion cache for any library()/require()/install.packages() calls
  if (completionBridge) {
    const libMatches = code.matchAll(/(?:library|require|install\.packages)\s*\(\s*["']?(\w+)["']?\s*\)/g);
    for (const m of libMatches) {
      if (m[1]) completionBridge.prewarmPackage(m[1]);
    }
  }
}

/**
 * Execute R code with pre-bound variables from the editor/chat context.
 * Same side effects as executeFromEditor (sync, completion bridge) but
 * routes through ConsoleClient.executeWithBindings for zero-escaping execution.
 */
export function executeFromEditorWithBindings(code, bindings) {
  if (!consoleClient?.ready) {
    console.warn("Console not ready");
    onErrorHandler?.("R console not ready. Please wait for initialization.");
    return;
  }

  markPendingSync();

  if (completionBridge) {
    completionBridge.setBusy(true);
  }
  setInterruptState(true);

  consoleClient.executeWithBindings(code, bindings);
}

/**
 * Set R working directory. Creates the directory first if it doesn't exist,
 * then sets the working directory.
 */
export function setWorkingDirectory(path) {
  if (!consoleClient?.ready) {
    console.warn("Console not ready for setwd");
    return;
  }
  const escaped = path.replace(/"/g, '\\"');
  consoleClient.execute(
    `dir.create("${escaped}", recursive = TRUE, showWarnings = FALSE); setwd("${escaped}")`,
    { trackHistory: false },
  );
}

export function clearConsole() {
  if (!consoleClient?.ready) return;
  consoleClient.clear();
}

function interruptExecution() {
  if (!consoleClient?.ready) return;
  consoleClient.interrupt();
}

/**
 * Update the interrupt button's visual state.
 * Called when code starts executing (running=true) and when prompt returns (running=false).
 */
function setInterruptState(running) {
  const btn = document.getElementById("console-interrupt");
  if (!btn) return;
  btn.disabled = !running;
  btn.classList.toggle("active", running);
}

/**
 * Copy all terminal content to clipboard
 */
export async function copyTerminalContent() {
  if (!consoleClient?.ready) {
    console.warn("Console not ready for copy");
    return;
  }

  try {
    const content = await consoleClient.copyTerminalContent();
    return content;
  } catch (error) {
    console.error("Failed to copy terminal content:", error);
    onErrorHandler?.("Failed to copy terminal content: " + error.message);
  }
}

/**
 * Get terminal content without copying to clipboard
 */
export async function getTerminalContent() {
  if (!consoleClient?.ready) {
    throw new Error("Console not ready");
  }
  return consoleClient.getTerminalContent();
}

export function focusConsole() {
  iframeElement?.focus();
}

export function isConsoleReady() {
  return isReady;
}

// ============ Mode API ============

/**
 * Get current mode
 */
export function getMode() {
  return consoleClient?.mode ?? "editor";
}

/**
 * Set mode programmatically (usually triggered by header)
 */
export function setMode(mode) {
  consoleClient?.setMode(mode);
}

// ============ Viewer API ============

export function clearViewer() {
  consoleClient?.clearViewer();
}

export function isViewerReady() {
  return consoleClient?.isViewerReady ?? false;
}

// Manual render methods (usually not needed - content auto-routes from console)
export function renderPlot(dataUrl, width, height) {
  consoleClient?.renderPlot(dataUrl, width, height);
}

export function renderWidget(html) {
  consoleClient?.renderWidget(html);
}

export function renderData(data, title) {
  consoleClient?.renderData(data, title);
}

// ============ Output API (chat mode) ============

export function clearOutput() {
  consoleClient?.clearOutput();
}

export function isOutputReady() {
  return consoleClient?.isOutputReady ?? false;
}

// ============ File System Operations ============

// Pending VFS operation queue — tracks fire-and-forget sidebar ops
// so syncBeforeRun can await them before executing code
const pendingVFSOps = new Set();

function trackVFSOp(promise) {
  pendingVFSOps.add(promise);
  promise.finally(() => pendingVFSOps.delete(promise));
  return promise;
}

/**
 * Await all pending fire-and-forget VFS operations.
 * Called by syncBeforeRun to ensure sidebar changes
 * (deletes, renames, creates) are flushed before code execution.
 */
export async function flushPendingVFSOps() {
  if (pendingVFSOps.size === 0) return;
  await Promise.allSettled([...pendingVFSOps]);
}

/**
 * Queue a VFS operation from the sidebar (fire-and-forget but tracked).
 * Unlike direct calls, failures are logged but don't throw.
 */
export function queueVFSOp(operation) {
  const promise = operation().catch((err) => console.warn("VFS op failed:", err));
  trackVFSOp(promise);
}

export async function writeFile(path, content, encoding = "utf8") {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.writeFile(path, content, encoding);
}

export async function readFile(path, encoding = "utf8") {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.readFile(path, encoding);
}

export async function deleteFile(path) {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.deleteFile(path);
}

export async function deleteDirectory(path) {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.deleteDirectory(path);
}

export async function createDirectory(path) {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.createDirectory(path);
}

export async function renamePath(oldPath, newPath) {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.renamePath(oldPath, newPath);
}

export async function listFiles(path = "/home/web_user") {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.listFiles(path);
}

export async function syncFiles(files) {
  if (!consoleClient?.ready) throw new Error("Console not ready");
  return consoleClient.syncFiles(files);
}

// ============ Event Handler Registration ============

// Console handlers
export function onPlot(handler) {
  onPlotHandler = handler;
}
export function onView(handler) {
  onViewHandler = handler;
}
export function onHtml(handler) {
  onHtmlHandler = handler;
}
export function onSessionRefresh(handler) {
  onSessionRefreshHandler = handler;
}

export function onReady(handler) {
  onReadyHandlers.push(handler);
  if (isReady) handler();
}

export function onWebRReady(handler) {
  onWebRReadyHandlers.push(handler);
  if (webRReady) handler();
}

export function onError(handler) {
  onErrorHandler = handler;
}

// Viewer handlers
export function onViewerReady(handler) {
  onViewerReadyHandler = handler;
  if (consoleClient?.isViewerReady) handler();
}
export function onPlotRendered(handler) {
  onPlotRenderedHandler = handler;
}
export function onWidgetRendered(handler) {
  onWidgetRenderedHandler = handler;
}
export function onDataRendered(handler) {
  onDataRenderedHandler = handler;
}
export function onViewerCleared(handler) {
  onViewerClearedHandler = handler;
}

// Output handlers (chat mode)
export function onOutputReady(handler) {
  onOutputReadyHandler = handler;
  if (consoleClient?.isOutputReady) handler();
}

// ============ Advanced ============

export function getConsoleClient() {
  return consoleClient;
}

export function getCompletionBridge() {
  return completionBridge;
}

export async function restartConsole() {
  if (consoleClient) {
    document.removeEventListener("mode:change", handleModeChange);
    consoleClient.destroy();
    consoleClient = null;
  }
  isReady = false;
  webRReady = false;
  initInProgress = false;
  completionBridge = null;

  if (iframeElement) {
    iframeElement.src = getSandboxUrl();
  }

  await initConsoleClient();
}

export function destroy() {
  if (consoleClient) {
    document.removeEventListener("mode:change", handleModeChange);
    consoleClient.destroy();
    consoleClient = null;
  }
  if (iframeElement && iframeElement.parentNode) {
    iframeElement.parentNode.removeChild(iframeElement);
  }
  iframeElement = null;
  isReady = false;
  webRReady = false;
  initInProgress = false;
}
