/**
 * Sandbox Entry Point
 *
 * This module initializes the R console sandbox and handles
 * communication with the parent window (reprex.org) via postMessage.
 *
 * When running standalone (not in iframe), it operates as a normal
 * R console without parent communication.
 */

import {
  initWebR,
  getWebR,
  isWebRReady,
  interruptR,
  getSessionState,
  getEnvironmentObjects,
  getLoadedPackages,
  getObjectStr,
  removeObject,
  listFiles,
  rComplete,
  rSignature,
  rPkgExports,
  rMembers,
} from "./webr-runtime.js";

import {
  initTerminal,
  appendToConsole,
  writePrompt,
  getTerminal,
  clearTerminal,
  clearLoadingMessage,
  getTerminalContent,
  resizeTerminal,
} from "./console.js";

// Parent window communication
let parentOrigin = null;
let isEmbedded = false;

// Execution ID — incremented on each executeCode/executeCodeWithBindings call.
// Tagged onto every stdout/stderr/prompt message so the parent can correlate
// output to the correct tool batch and discard stale messages.
let execId = 0;


/**
 * Send a message to the parent window (if embedded)
 */
export function sendToParent(message) {
  if (isEmbedded && parentOrigin && window.parent !== window) {
    window.parent.postMessage(message, parentOrigin);
  }
}

/**
 * Handle messages from parent window
 */
function handleParentMessage(event) {
  // Validate origin - only accept from configured parent
  if (parentOrigin && event.origin !== parentOrigin) {
    console.warn("Message from unexpected origin:", event.origin);
    return;
  }

  const { type, ...data } = event.data;

  switch (type) {
    case "init":
      // Parent is initializing connection
      parentOrigin = event.origin;
      isEmbedded = true;
      updateStatus("connected", "Connected");
      sendToParent({
        type: "ready",
        crossOriginIsolated: !!window.crossOriginIsolated,
      });
      break;

    case "execute":
      executeCode(data.code);
      break;

    case "exec-with-bindings":
      executeCodeWithBindings(data.code, data.bindings);
      break;

    case "eval-capture":
      evalCapture(data.id, data.code);
      break;

    case "interrupt":
      interruptR();
      break;


    case "resize":
      resizeTerminal(data.cols, data.rows);
      break;

    case "clear":
      clearTerminal();
      break;

    // Session state requests
    case "get:session":
      handleGetSession(data);
      break;

    case "get:objects":
      handleGetObjects(data);
      break;

    case "get:packages":
      handleGetPackages(data);
      break;

    case "get:str":
      handleGetStr(data);
      break;

    case "remove:object":
      handleRemoveObject(data);
      break;

    case "get:files":
      handleGetFiles(data);
      break;

    case "get:terminal-content":
      handleGetTerminalContent(data);
      break;

    // File system operations
    case "fs:write":
      handleFsWrite(data);
      break;

    case "fs:read":
      handleFsRead(data);
      break;

    case "fs:delete":
      handleFsDelete(data);
      break;

    case "fs:list":
      handleFsList(data);
      break;

    case "fs:sync":
      handleFsSync(data);
      break;

    case 'fs:rmdir':
      handleFsRmdir(data);
      break;

    case 'fs:mkdir':
      handleFsMkdir(data);
      break;

    case 'fs:rename':
      handleFsRename(data);
      break;

    // Completion requests (silent evalR — no terminal output)
    case "completion:complete":
      handleCompletionComplete(data);
      break;

    case "completion:signature":
      handleCompletionSignature(data);
      break;

    case "completion:pkg-exports":
      handleCompletionPkgExports(data);
      break;

    case "completion:members":
      handleCompletionMembers(data);
      break;

    default:
      console.warn("Unknown message type from parent:", type);
  }
}

/**
 * Sanitize code before sending to R.
 * Replaces invisible/special Unicode characters that break R parsing
 * (commonly introduced by copy-paste from web pages, PDFs, etc.)
 */
function sanitizeCode(code) {
  return code
    .replace(/\r\n/g, "\n")           // Windows line endings → Unix
    .replace(/\r/g, "")               // Stray carriage returns → remove
    .replace(/[\u201C\u201D\u201E]/g, '"')  // Smart/low-9 double quotes → straight
    .replace(/[\u2018\u2019\u201A]/g, "'")  // Smart/low-9 single quotes → straight
    .replace(/[\u2032]/g, "'")         // Prime → single quote
    .replace(/[\u2033]/g, '"')         // Double prime → double quote
    .replace(/\u2212/g, "-")           // Unicode minus sign → hyphen
    .replace(/[\u2013\u2014]/g, "-")   // En/em dash → hyphen
    .replace(/[\u00AD]/g, "")          // Soft hyphen → remove
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ") // All Unicode spaces → regular space
    .replace(/[\u200B-\u200F\u2028\u2029\u2060\uFEFF]/g, ""); // Zero-width/directional/line-paragraph separators → remove
}

/**
 * Execute R code (received from parent)
 */
async function executeCode(code) {
  const webR = getWebR();
  if (!webR || !isWebRReady()) {
    sendToParent({ type: "error", message: "WebR not ready" });
    return;
  }

  // Drain any pending stdout from prior calls. R's Emscripten layer
  // buffers cat() output without trailing newlines. This flush ensures
  // stale output is emitted BEFORE the new execId is set.
  try { await webR.evalRVoid('invisible(NULL)'); } catch (e) {}

  ++execId;
  sendToParent({ type: "exec-started", execId });
  const clean = sanitizeCode(code);

  try {
    // Multi-line code: write to temp file and source() it.
    // Avoids R's ReadConsole 4096-byte stdin buffer limit and produces
    // clean echo output (> / + prompts with output after each expression),
    // matching webr.sh behavior.
    // Single-line code: direct writeConsole for instant REPL feel.
    // Clear R's pending prompt from the terminal before source() echoes,
    // otherwise we get double prompts: "> > code" instead of "> code".
    // Same technique as webr.sh (George Stagg's REPL).
    const term = getTerminal();
    if (term) term.write('\x1b[2K\r');

    if (clean.includes("\n")) {
      const tmpPath = "/tmp/.reprex_exec.R";
      await webR.FS.writeFile(tmpPath, new TextEncoder().encode(clean));
      webR.writeConsole('source("/tmp/.reprex_exec.R", echo = TRUE, max.deparse.length = Inf)');
    } else {
      webR.writeConsole(clean);
    }
  } catch (error) {
    sendToParent({ type: "error", message: error.message });
  }
}

/**
 * Execute R code with pre-bound variables (received from parent).
 *
 * Data values are bound to .GlobalEnv via WebR's bind API, completely
 * bypassing the R parser. The code template references __var__ placeholders
 * which resolve to the bound values. After execution, only the __var__
 * plumbing is removed — any objects the code itself created persist.
 *
 * This is the parameterized-query equivalent for R: user data never
 * enters the R source string, eliminating all escaping bugs.
 */
async function executeCodeWithBindings(code, bindings) {
  const webR = getWebR();
  if (!webR || !isWebRReady()) {
    sendToParent({ type: "error", message: "WebR not ready" });
    return;
  }

  // Drain any pending stdout from prior writeConsole (RunR) calls.
  // R's Emscripten layer buffers cat() output and may not flush until
  // the next R operation. This evalRVoid triggers that flush BEFORE
  // we set up the new batch, so stale output goes to the original
  // handler (not captured by any batch).
  try { await webR.evalRVoid('invisible(NULL)'); } catch (e) {}

  ++execId;
  sendToParent({ type: "exec-started", execId });
  const clean = sanitizeCode(code);
  const bindingNames = Object.keys(bindings || {});

  try {
    // 1. Bind inputs to .GlobalEnv via WebR's bind API (bypasses R parser)
    for (const [name, value] of Object.entries(bindings || {})) {
      await webR.objs.globalEnv.bind(name, value);
    }

    // 2. Build the tool code wrapped in local() with on.exit cleanup.
    //    tryCatch wraps everything so R errors produce clean messages
    //    (not full eval(quote({...})) tracebacks that leak tool internals).
    let onExitCleanup = "";
    if (bindingNames.length > 0) {
      const rmExpr = bindingNames.map(n => JSON.stringify(n)).join(", ");
      onExitCleanup = `on.exit(rm(list = c(${rmExpr}), envir = .GlobalEnv), add = TRUE)\n`;
    }
    const toolCode = `local({\n${onExitCleanup}${clean}\n})`;

    // 3. Use capture.output() + evalR to bypass R's stdout buffer entirely.
    //    tryCatch inside R captures errors as clean strings — no traceback.
    //    Returns "OK\n<stdout>" on success, "ERR\n<error message>" on error.
    const captureCode = `tryCatch({
      paste0("OK\\n", paste(capture.output(${toolCode}), collapse = "\\n"))
    }, error = function(e) {
      paste0("ERR\\n", conditionMessage(e))
    })`;
    const result = await webR.evalR(captureCode);
    const raw = await result.toString();

    const newlineIdx = raw.indexOf("\n");
    const tag = raw.substring(0, newlineIdx);
    const body = raw.substring(newlineIdx + 1);

    const stdout = tag === "OK" ? body : "";
    const rError = tag === "ERR" ? body : null;

    // 4. Echo the original tool code to terminal
    const lines = clean.split("\n");
    lines.forEach((line, index) => {
      const prompt = index === 0 ? "> " : "+ ";
      appendToConsole(prompt + line, "input");
    });
    if (stdout) appendToConsole(stdout, "output");
    if (rError) appendToConsole(`Error: ${rError}`, "error");

    // 5. Send captured output to parent as structured messages.
    sendToParent({ type: "stdout", data: stdout, execId });
    if (rError) {
      sendToParent({ type: "stderr", data: `Error: ${rError}`, execId });
    }
    sendToParent({ type: "prompt", data: "> ", execId });

  } catch (error) {
    console.error("executeCodeWithBindings error:", error);
    // JS-level error (bind failed, evalR crashed, etc.)
    const errMsg = error.message || String(error);
    sendToParent({ type: "stderr", data: errMsg, execId });
    sendToParent({ type: "prompt", data: "> ", execId });
  }
}

/**
 * Silent R evaluation with captured output.
 * Uses the _operation request/response pattern (id-based).
 * No execId, no terminal echo, no drain — purely for getting a string result.
 */
async function evalCapture(id, code) {
  const webR = getWebR();
  if (!webR || !isWebRReady()) {
    sendToParent({ type: "eval-capture:result", id, error: "WebR not ready" });
    return;
  }
  try {
    const captureCode = `tryCatch({
      paste(capture.output(${code}), collapse = "\\n")
    }, error = function(e) { paste0("ERR:", conditionMessage(e)) })`;
    const result = await webR.evalR(captureCode);
    const raw = await result.toString();
    if (typeof result.destroy === "function") await result.destroy();
    if (raw.startsWith("ERR:")) {
      sendToParent({ type: "eval-capture:result", id, error: raw.slice(4) });
    } else {
      sendToParent({ type: "eval-capture:result", id, stdout: raw });
    }
  } catch (e) {
    sendToParent({ type: "eval-capture:result", id, error: e.message || String(e) });
  }
}

// ============ Session State Handlers ============

/**
 * Get full session state (objects, packages, files)
 */
async function handleGetSession({ id }) {
  try {
    const state = await getSessionState();
    sendToParent({ type: "session:state", id, ...state });
  } catch (error) {
    sendToParent({ type: "error", id, message: error.message });
  }
}

/**
 * Get environment objects only
 */
async function handleGetObjects({ id }) {
  try {
    const objects = await getEnvironmentObjects();
    sendToParent({ type: "objects:result", id, objects });
  } catch (error) {
    sendToParent({ type: "error", id, message: error.message });
  }
}

/**
 * Get loaded packages only
 */
async function handleGetPackages({ id }) {
  try {
    const packages = await getLoadedPackages();
    sendToParent({ type: "packages:result", id, packages });
  } catch (error) {
    sendToParent({ type: "error", id, message: error.message });
  }
}

/**
 * Get str() output for an object
 */
async function handleGetStr({ id, name }) {
  try {
    const content = await getObjectStr(name);
    sendToParent({ type: "str:result", id, name, content });
  } catch (error) {
    sendToParent({ type: "error", id, message: error.message });
  }
}

/**
 * Remove an object from the global environment
 */
async function handleRemoveObject({ id, name }) {
  try {
    await removeObject(name);
    // After removal, send updated objects list
    const objects = await getEnvironmentObjects();
    sendToParent({ type: "remove:result", id, name, success: true, objects });
  } catch (error) {
    sendToParent({ type: "error", id, message: error.message });
  }
}

/**
 * Get files list
 */
async function handleGetFiles({ id, path = "/home/web_user" }) {
  try {
    const files = await listFiles(path);
    sendToParent({ type: "files:result", id, path, files });
  } catch (error) {
    sendToParent({ type: "error", id, message: error.message });
  }
}

/**
 * Get terminal content for copying
 */
function handleGetTerminalContent({ id }) {
  try {
    const content = getTerminalContent();
    sendToParent({ type: "terminal-content:result", id, content });
  } catch (error) {
    sendToParent({ type: "error", id, message: error.message });
  }
}

// ============ File System Operations ============

async function handleFsWrite({ id, path, content, encoding = "utf8" }) {
  try {
    const webR = getWebR();
    let data;

    if (encoding === "base64") {
      const binary = atob(content);
      data = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        data[i] = binary.charCodeAt(i);
      }
    } else {
      data = new TextEncoder().encode(content);
    }

    // Ensure parent directories exist (like handleFsSync does)
    const dirPath = path.substring(0, path.lastIndexOf("/"));
    if (dirPath) await ensureDir(webR, dirPath);

    await webR.FS.writeFile(path, data);
    sendToParent({ type: "fs:result", id, success: true });
  } catch (error) {
    sendToParent({
      type: "fs:result",
      id,
      success: false,
      error: error.message,
    });
  }
}

async function handleFsRead({ id, path, encoding = "utf8" }) {
  try {
    const webR = getWebR();
    const data = await webR.FS.readFile(path);

    let content;
    if (encoding === "base64") {
      let binary = "";
      for (let i = 0; i < data.length; i++) {
        binary += String.fromCharCode(data[i]);
      }
      content = btoa(binary);
    } else {
      content = new TextDecoder("utf-8").decode(data);
    }

    sendToParent({ type: "fs:result", id, success: true, content });
  } catch (error) {
    sendToParent({
      type: "fs:result",
      id,
      success: false,
      error: error.message,
    });
  }
}

async function handleFsDelete({ id, path }) {
  try {
    const webR = getWebR();
    await webR.FS.unlink(path);
    sendToParent({ type: "fs:result", id, success: true });
  } catch (error) {
    sendToParent({
      type: "fs:result",
      id,
      success: false,
      error: error.message,
    });
  }
}

async function handleFsList({ id, path }) {
  try {
    const files = await listFiles(path);
    sendToParent({ type: "fs:result", id, success: true, files });
  } catch (error) {
    sendToParent({
      type: "fs:result",
      id,
      success: false,
      error: error.message,
    });
  }
}

async function handleFsRename({ id, oldPath, newPath }) {
  try {
    const webR = getWebR();
    // Ensure the parent directory of the new path exists
    const parentDir = newPath.substring(0, newPath.lastIndexOf("/"));
    if (parentDir) await ensureDir(webR, parentDir);
    await webR.FS.rename(oldPath, newPath);
    sendToParent({ type: "fs:result", id, success: true });
  } catch (error) {
    sendToParent({ type: "fs:result", id, success: false, error: error.message });
  }
}

async function handleFsMkdir({ id, path }) {
  try {
    const webR = getWebR();
    await ensureDir(webR, path);
    sendToParent({ type: "fs:result", id, success: true });
  } catch (error) {
    sendToParent({ type: "fs:result", id, success: false, error: error.message });
  }
}

// Helper to recursively create directories
async function ensureDir(webR, dirPath) {
  const parts = dirPath.split('/').filter(Boolean);
  let current = '';
  
  for (const part of parts) {
    current += '/' + part;
    try {
      await webR.FS.mkdir(current);
    } catch (e) {
      // Directory likely already exists, ignore EEXIST errors
    }
  }
}

async function handleFsSync({ id, files }) {
  try {
    const webR = getWebR();
    const results = [];
    
    for (const file of files) {
      try {
        // Ensure parent directory exists
        const dirPath = file.path.substring(0, file.path.lastIndexOf('/'));
        await ensureDir(webR, dirPath);
        
        // Handle encoding
        let data;
        if (file.encoding === 'base64') {
          const binary = atob(file.content);
          data = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) {
            data[i] = binary.charCodeAt(i);
          }
        } else {
          data = new TextEncoder().encode(file.content);
        }
        
        await webR.FS.writeFile(file.path, data);
        results.push({ path: file.path, success: true });
      } catch (error) {
        console.error(`Failed to write ${file.path}:`, error);
        results.push({ path: file.path, success: false, error: error.message });
      }
    }
    
    sendToParent({ type: 'fs:result', id, success: true, results });
  } catch (error) {
    console.error('handleFsSync error:', error);
    sendToParent({ type: 'fs:result', id, success: false, error: error.message });
  }
}

async function handleFsRmdir({ id, path }) {
  try {
    const webR = getWebR();
    
    // Recursively delete directory contents
    async function rmrf(dirPath) {
      let entries;
      try {
        // Use R to list contents
        const result = await webR.evalR(`
          local({
            path <- "${dirPath}"
            if (!dir.exists(path)) return(list(names = character(0), isDir = logical(0)))
            entries <- list.files(path, all.files = TRUE, full.names = FALSE)
            entries <- entries[!entries %in% c(".", "..")]
            if (length(entries) == 0) return(list(names = character(0), isDir = logical(0)))
            fullPaths <- file.path(path, entries)
            isDir <- file.info(fullPaths)$isdir
            list(names = entries, isDir = isDir)
          })
        `);
        
        const data = await result.toJs();
        const names = data.values?.[0]?.values || [];
        const isDir = data.values?.[1]?.values || [];
        
        entries = names.map((name, i) => ({
          name,
          isDirectory: !!isDir[i]
        }));
      } catch (e) {
        console.warn('Could not list directory:', dirPath, e);
        entries = [];
      }
      
      // Delete contents first
      for (const entry of entries) {
        const fullPath = `${dirPath}/${entry.name}`;
        if (entry.isDirectory) {
          await rmrf(fullPath);
        } else {
          try {
            await webR.FS.unlink(fullPath);
          } catch (e) {
            console.warn(`Could not delete file ${fullPath}:`, e);
          }
        }
      }
      
      // Delete the directory itself
      try {
        await webR.FS.rmdir(dirPath);
      } catch (e) {
        console.warn(`Could not delete directory ${dirPath}:`, e);
      }
    }
    
    await rmrf(path);
    sendToParent({ type: 'fs:result', id, success: true });
  } catch (error) {
    console.error('handleFsRmdir error:', error);
    sendToParent({ type: 'fs:result', id, success: false, error: error.message });
  }
}

// ============ Completion Handlers ============

async function handleCompletionComplete({ id, line, cursorCol }) {
  try {
    const data = await rComplete(line, cursorCol);
    sendToParent({ type: "completion:result", id, data });
  } catch (error) {
    sendToParent({ type: "completion:result", id, data: null, error: error.message });
  }
}

async function handleCompletionSignature({ id, fnName }) {
  try {
    const data = await rSignature(fnName);
    sendToParent({ type: "completion:result", id, data });
  } catch (error) {
    sendToParent({ type: "completion:result", id, data: null, error: error.message });
  }
}

async function handleCompletionPkgExports({ id, pkgName }) {
  try {
    const data = await rPkgExports(pkgName);
    sendToParent({ type: "completion:result", id, data });
  } catch (error) {
    sendToParent({ type: "completion:result", id, data: null, error: error.message });
  }
}

async function handleCompletionMembers({ id, objName }) {
  try {
    const data = await rMembers(objName);
    sendToParent({ type: "completion:result", id, data });
  } catch (error) {
    sendToParent({ type: "completion:result", id, data: null, error: error.message });
  }
}

// ============ Status & Output Handlers ============

/**
 * Update status indicator
 */
function updateStatus(state, text) {
  const status = document.getElementById("status");
  if (status) {
    status.className = state;
    status.textContent = text;
    status.style.display = isEmbedded ? "block" : "none";
  }
}

/**
 * Push session state to parent immediately (no debounce).
 * Only used for auto-refresh after user console commands.
 * During batch tool execution, the parent requests state explicitly
 * via get:session after each tool completes.
 */
async function refreshSession() {
  try {
    const state = await getSessionState();
    sendToParent({ type: "session:state", ...state });
  } catch (error) {
    console.error("Error refreshing session state:", error);
  }
}

/**
 * Output handlers - these get called by webr-runtime.js
 */
// Strip terminal control sequences that leak from WebR's R output.
// xterm.js manages its own cursor via JS config — these are noise.
const ANSI_NOISE_RE = /\x1b\[\??[0-9;]*[a-zA-Z]|\[\?25[hl]/g;
function cleanOutput(text) {
  return text.replace(ANSI_NOISE_RE, "");
}

export const outputHandlers = {
  stdout(data) {
    const clean = cleanOutput(data);
    appendToConsole(clean, "output");
    sendToParent({ type: "stdout", data: clean, execId });
  },

  stderr(data) {
    const clean = cleanOutput(data);
    appendToConsole(clean, "error");
    sendToParent({ type: "stderr", data: clean, execId });
  },

  prompt(data) {
    writePrompt(data);
    sendToParent({ type: "prompt", data, execId });
  },

  plot(dataUrl, width, height) {
    sendToParent({ type: "plot", dataUrl, width, height });
  },

  view(data, title) {
    sendToParent({ type: "view", data, title });
  },

  html(content) {
    sendToParent({ type: "html", content });
  },

  pager(content) {
    appendToConsole(content, "output");
    sendToParent({ type: "pager", content });
  },

  sessionRefresh() {
    // Auto-refresh after every prompt — UI always gets current state.
    refreshSession();
  },

  closed() {
    appendToConsole("WebR session closed", "info");
    sendToParent({ type: "closed" });
  },

  error(message) {
    appendToConsole(message, "error");
    sendToParent({ type: "error", message });
  },
};

// ============ Initialization ============

/**
 * Initialize the sandbox
 */
async function init() {
  // Check if we're embedded in an iframe
  isEmbedded = window.parent !== window;

  // Runtime options from the URL. `persistLibrary=on` opts into OPFS-backed .libPaths().
  const initParams = new URLSearchParams(window.location.search);
  const webROptions = {
    persistLibrary: initParams.get("persistLibrary") === "on",
  };

  if (isEmbedded) {
    // Listen for messages from parent
    window.addEventListener("message", handleParentMessage);
    updateStatus("connecting", "Waiting for parent...");
  }

  // Initialize terminal
  const container = document.getElementById("terminal-container");
  initTerminal(container);

  // Initialize WebR
  try {
    await initWebR(outputHandlers, webROptions);
    clearLoadingMessage();
  } catch (error) {
    appendToConsole("Failed to initialize WebR: " + error.message, "error");
    updateStatus("error", "WebR Error");
    sendToParent({
      type: "error",
      message: "WebR initialization failed: " + error.message,
    });
  }
}

// Start initialization when DOM is ready
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

// Handle window resize
window.addEventListener("resize", () => {
  resizeTerminal();
});

// Expose for debugging
window.sandbox = {
  sendToParent,
  getWebR,
  isWebRReady,
  getTerminalContent,
  getSessionState,
  isEmbedded: () => isEmbedded,
};