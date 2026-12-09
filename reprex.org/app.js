// app.js
import { w2layout } from "./lib/js/w2ui.js";
import { Header } from "/js/header.js";
import { SidebarEditor } from "/js/editor_sidebar.js";

// Editor components
import { Editor } from "/js/editor_edit.js";
import { Console, onReady, onWebRReady, executeFromEditorWithBindings, getConsoleClient } from "/js/editor_console.js";
import { Viewer } from "/js/editor_view.js";

// Editor client
import { initSessionSync } from "/js/editor-client.js";

// Chat components
import { ChatMain } from "/js/chat_main.js";
import { ChatOutput } from "/js/chat_main_output.js";

// Chat client
import { initChatClient } from "/js/chat-client.js";
import {
  addMessage,
  addToolCall,
  finalizeToolCall,
  removeStreamingMessage,
} from "/js/chat_main_messages.js";

// Popups (self-registers event listeners on import)
import { loadProjectFromUrl } from "/js/popups.js";

// Layout styles
import { hstyle } from "/js/utils.js";

// Main app layout
const App = new w2layout({
  box: "#app",
  name: "layout",
  padding: 4,
  panels: [
    {
      type: "top",
      size: 35,
      resizable: false,
      style: hstyle,
      overflow: "hidden",
    },
    {
      type: "left",
      size: 250,
      resizable: true,
      style: "background-color: white; border: 1px solid #efefef; padding: 0;",
      overflow: "hidden",
    },
    { type: "main", style: "background-color: white;", overflow: "hidden" },
    {
      type: "right",
      size: "40%",
      resizable: true,
      style: "background-color: white;",
      overflow: "hidden",
    },
  ],
});

// Editor layout (nested in main)
const EditorLayout = new w2layout({
  name: "editorLayout",
  padding: 2,
  panels: [
    { type: "main", style: "background-color: white;", overflow: "hidden" },
    {
      type: "bottom",
      size: "30%",
      resizable: true,
      style: "background-color: white;",
      overflow: "hidden",
    },
  ],
});

// Container layouts for show/hide
const MainContainer = new w2layout({
  name: "mainContainer",
  padding: 0,
  panels: [
    {
      type: "main",
      style: "background-color: white; position: relative;",
      overflow: "hidden",
    },
  ],
});

const RightContainer = new w2layout({
  name: "rightContainer",
  padding: 0,
  panels: [
    {
      type: "main",
      style: "background-color: white; position: relative;",
      overflow: "hidden",
    },
  ],
});

// ============================================================================
// INITIALIZATION
// ============================================================================

let initialized = false;

function initializeLayouts() {
  if (initialized) return;
  initialized = true;

  // Header and sidebar (always visible)
  App.html("top", Header);
  App.html("left", SidebarEditor);

  // Set up main panel HTML directly
  App.html(
    "main",
    `
        <div id="uiEditor" style="width: 100%; height: 100%; position: absolute; top: 0; left: 0;"></div>
        <div id="uiChat" style="width: 100%; height: 100%; position: absolute; top: 0; left: 0; display: none;"></div>
    `,
  );

  App.html(
    "right",
    `
        <div id="viewerEditor" style="width: 100%; height: 100%; position: absolute; top: 0; left: 0;"></div>
        <div id="viewerChat" style="width: 100%; height: 100%; position: absolute; top: 0; left: 0; display: none;"></div>
    `,
  );

  // Use queueMicrotask to wait for DOM update
  queueMicrotask(() => {
    EditorLayout.render("#uiEditor");
    EditorLayout.html("main", Editor);
    EditorLayout.html("bottom", Console);
    ChatMain.render("#uiChat");

    Viewer.render("#viewerEditor");
    ChatOutput.render("#viewerChat");

    // Initialize ChatClient after layouts are ready
    initializeChatClient();
  });
}

/**
 * Initialize the ChatClient with event handlers
 */
function initializeChatClient() {
  initChatClient({
    onMessageComplete: (text, role, options) => {
      addMessage(text, role, options);
    },
    onToolStart: (toolUseId, toolName, args) => {
      addToolCall(toolUseId, toolName, args);
    },
    onToolComplete: (toolUseId, result) => {
      // Check both JS-level errors and R-level errors (which come through stderr)
      const hasErrors = result.error ||
        (result.stderr && /^Error\b/m.test(result.stderr));
      finalizeToolCall(toolUseId, !hasErrors, result);
    },
    onError: (error) => {
      removeStreamingMessage();
      addMessage(`Error: ${error.message}`, "error");
    },
    onAbort: () => {
      // Manual stops are handled by chat-input.js, this is for unexpected aborts
    },
  });
}

App.on("render", (event) => {
  event.done(() => {
    initializeLayouts();
  });
});

// Render the app
App.render();

// ============================================================================
// CLIPBOARD PROXY (for sandboxed iframes that can't access Clipboard API)
// ============================================================================

window.addEventListener("message", (e) => {
  if (e.data?.type === "clipboard:copy" && typeof e.data.text === "string") {
    // Only accept from our scrapeable.com origins
    if (e.origin && (e.origin.endsWith(".scrapeable.com") || e.origin.includes("localhost"))) {
      navigator.clipboard.writeText(e.data.text).catch((err) => {
        console.error("Clipboard proxy failed:", err);
      });
    }
  }
});

// ============================================================================
// SIDEBAR
// ============================================================================

let sidebarVisible = true;

export function getSidebarState() {
  return sidebarVisible;
}

export function toggleSidebar() {
  sidebarVisible = !sidebarVisible;

  if (sidebarVisible) {
    App.show("left");
  } else {
    App.hide("left");
  }

  return sidebarVisible;
}

// ============================================================================
// MODE SWITCHING
// ============================================================================

let currentMode = "editor";

export function getMode() {
  return currentMode;
}

export function setMode(mode) {
  if (mode === currentMode) return;

  const uiEditor = document.getElementById("uiEditor");
  const uiChat = document.getElementById("uiChat");
  const viewerEditor = document.getElementById("viewerEditor");
  const viewerChat = document.getElementById("viewerChat");

  if (mode === "editor") {
    uiEditor.style.display = "block";
    uiChat.style.display = "none";
    viewerEditor.style.display = "block";
    viewerChat.style.display = "none";
    currentMode = "editor";
  } else if (mode === "chat") {
    uiEditor.style.display = "none";
    uiChat.style.display = "block";
    viewerEditor.style.display = "none";
    viewerChat.style.display = "block";
    currentMode = "chat";
  }

  document.dispatchEvent(
    new CustomEvent("mode:changed", { detail: { mode: currentMode } }),
  );
}

// Initialize session sync once console iframe is ready
onReady(() => {
  initSessionSync();
});

// Wait for WebR to be fully initialized (first R prompt) before loading URL projects
onWebRReady(() => {
  // Check for project ID in URL query params
  const urlParams = new URLSearchParams(window.location.search);
  const projectId = urlParams.get("id");
  if (projectId) {
    loadProjectFromUrl(projectId);
  }
});

// ============================================================================
// WEBINSPECT: push captured network requests into WebR as a data.frame
// ============================================================================

document.addEventListener("webinspect:captured", (e) => {
  const { name, captures } = e.detail;
  if (!captures.length) return;

  const code = [
    "local({",
    "  .df <- data.frame(",
    "    url = `__urls__`,",
    "    method = `__methods__`,",
    "    status = as.integer(`__statuses__`),",
    "    content_type = `__content_types__`,",
    "    body = `__bodies__`,",
    "    body_truncated = as.logical(`__truncated__`),",
    "    post_data = `__post_data__`,",
    "    request_headers = `__req_headers__`,",
    "    response_headers = `__resp_headers__`,",
    "    stringsAsFactors = FALSE",
    "  )",
    "  assign(`__name__`, .df, envir = .GlobalEnv)",
    '  cat(paste0("[WebInspect] ", nrow(.df), " requests -> ", `__name__`, "\\n"))',
    "})",
  ].join("\n");

  const bindings = {
    __name__: name,
    __urls__: captures.map((c) => c.url),
    __methods__: captures.map((c) => c.method),
    __statuses__: captures.map((c) => c.status ?? 0),
    __content_types__: captures.map((c) => c.contentType ?? ""),
    __bodies__: captures.map((c) => c.body ?? ""),
    __truncated__: captures.map((c) => c.bodyTruncated ? "TRUE" : "FALSE"),
    __post_data__: captures.map((c) => c.postData ?? ""),
    __req_headers__: captures.map((c) => JSON.stringify(c.requestHeaders ?? {})),
    __resp_headers__: captures.map((c) => JSON.stringify(c.responseHeaders ?? {})),
  };

  executeFromEditorWithBindings(code, bindings);

  // Refresh session/environment pane after binding execution completes.
  // The sandbox sends a "prompt" when done — use a one-shot listener
  // to trigger requestSessionState so the new object appears.
  const cc = getConsoleClient();
  if (cc) {
    const origOnPrompt = cc.onPrompt;
    cc.onPrompt = (data, eid) => {
      cc.onPrompt = origOnPrompt;
      origOnPrompt(data, eid);
      cc.requestSessionState().catch(() => {});
    };
  }
});

export { App, EditorLayout, MainContainer, RightContainer };
